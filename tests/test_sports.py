"""Offline public-data contract tests. Run with python3 -m unittest discover -s tests."""
import unittest
from datetime import date
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlparse

import httpx
from fastapi.testclient import TestClient

from api import espn_public as espn
from api import predictions
from api.player_log import game_log, log_stats
from app import app
from db import store


def event(eid=1, when="2026-12-20T01:20Z", state="post", score=("34", "28")):
    return {
        "id": str(eid), "date": when, "season": {"year": 2026, "type": 2},
        "status": {"type": {"state": state, "completed": state == "post"}},
        "competitions": [{"competitors": [
            {"homeAway": side, "score": points, "team": {"id": str(i), "abbreviation": team}}
            for i, (side, team, points) in enumerate(zip(("home", "away"), ("BUF", "CHI"), score), 2)
        ]}],
    }


class SportsTests(unittest.TestCase):
    def setUp(self):
        espn._cache.clear()
        # No real upstream or store in this suite.
        block = patch.object(httpx, "get", side_effect=AssertionError("Unexpected external request"))
        block.start()
        self.addCleanup(block.stop)
        disabled = patch.object(store, "store_enabled", return_value=False)
        disabled.start()
        self.addCleanup(disabled.stop)
        self.client = TestClient(app, headers={"X-Device-Id": "unit-test"})

    def test_range_regression_filter_before_limit_and_keep_current(self):
        calls = []
        def read(url, params):
            self.assertIn("/football/nfl/", url)
            key = params.get("dates")
            calls.append(key)
            if not key:
                return {"events": [event(2, state="pre", score=("0", "0"))]}
            self.assertRegex(key, r"^\d{6}$")
            self.assertGreater(params["limit"], 232)
            other = event(3)
            other["competitions"][0]["competitors"][0]["team"]["abbreviation"] = "NE"
            return {"events": [other, event(), event(2, state="pre")]}
        with patch.object(espn, "_get_json", read):
            body = self.client.get("/api/feed?favorite_teams=NFL:BUF&limit=80").json()
        self.assertEqual([row["id"] for row in body["games"]], [1, 2])
        self.assertIsNone(body["games"][1]["home_score"])
        self.assertLessEqual(len(calls), 7)
        self.assertFalse(body["partial"])

    def test_failure_partial_empty(self):
        def mixed(url, params):
            if "dates" in params:
                raise httpx.ReadTimeout("source")
            return {"events": [event(2, state="in")]}
        with patch.object(espn, "_get_json", mixed):
            body = self.client.get("/api/feed?sport=NFL").json()
            self.assertTrue(body["partial"])
            self.assertEqual(body["games"][0]["status"], "live")
        with patch.object(espn, "_get_json", return_value={}):
            self.assertEqual(self.client.get("/api/feed?sport=NBA").status_code, 503)
            self.assertEqual(self.client.get("/api/games/calendar?sport=NBA&period=2021-01").status_code, 503)
        with patch.object(espn, "_get_json", return_value={"events": []}):
            body = self.client.get("/api/feed?sport=NFL").json()
            self.assertFalse(body["partial"])
            self.assertEqual(body["games"], [])

    def test_calendar_rollovers_old_and_late_season(self):
        for league in ("NFL", "NBA"):
            for month, kickoff in [
                ("2016-12", "2017-01-01T01:00Z"), ("2017-01", "2017-01-02T01:00Z"),
                ("2020-08", "2020-08-03T02:00Z"), ("2025-06", "2025-06-23T00:00Z"),
                ("2026-09", "2026-09-11T00:00Z"), ("2026-10", "2026-10-25T20:00Z"),
            ]:
                with self.subTest(league=league, month=month), patch.object(
                    espn, "_get_json", return_value={"events": [event(1, kickoff), event(1, kickoff)]}
                ) as read:
                    body = self.client.get(f"/api/games/calendar?sport={league}&period={month}").json()
                    self.assertEqual(len(body["games"]), 1)
                    read.assert_called_once()
                    self.assertEqual(read.call_args.args[1]["dates"], month.replace("-", ""))
        with patch.object(espn, "_get_json", return_value={"events": [event(1, "2025-06-23T00:00Z")]}):
            self.assertEqual(self.client.get("/api/games?sport=NBA&date=2025-06-22").json()["total"], 1)
        self.assertEqual(self.client.get("/api/games/calendar?sport=NBA&period=2025-02-29").status_code, 422)
        self.assertEqual(espn._months(date(2025, 10, 1), date(2026, 1, 12), 3), ["202601", "202512", "202511"])

    def test_refresh_cache_and_score_change(self):
        def response(url, **kwargs):
            self.assertEqual(parse_qs(urlparse(url).query)["limit"], ["50"])
            return Mock(json=lambda: {"events": [event(state="in", score=(read.call_count, "0"))]})
        with patch.object(httpx, "get", side_effect=response) as read, patch.object(espn.time, "monotonic", side_effect=[0, 10, 30]):
            scores = [espn.fetch_espn_scoreboard("NFL", limit=50)[0]["home_score"] for _ in range(3)]
        self.assertEqual(scores, [1, 1, 2])

    def test_malformed_rows_and_published_zero(self):
        with patch.object(espn, "_get_json", return_value={"events": [{}, event(score=("0", None))]}):
            page = espn.calendar_page("NFL", "2026-12")
            self.assertTrue(page.failed)
            self.assertEqual(page.games[0]["home_score"], 0)
            self.assertIsNone(page.games[0]["away_score"])

    def test_standings_never_derive_from_sample(self):
        def entry(i, **stats):
            return {"team": {"id": i, "abbreviation": "BUF", "displayName": "Bills"},
                    "stats": [{"name": k, "value": v} for k, v in stats.items()]}
        entries = [entry(1, wins=0, losses=0, ties=0, winPercent=0), entry(2, wins=3),
                   entry(3, wins=3, losses=2, ties=1, winPercent=.583)]
        with patch.object(espn, "_get_json", return_value={"children": [{"standings": {"entries": entries}}]}):
            records = espn.fetch_standings("NFL")
        self.assertEqual([r["team_id"] for r in records], [3, 1])
        self.assertEqual(records[0]["ties"], 1)
        self.assertIsNone(records[1]["win_pct"])

    def test_score_never_settles_live_or_unknown(self):
        for name, state, completed, expected in [
            ("STATUS_HALFTIME", "in", False, "live"), ("STATUS_IN_PROGRESS", "in", False, "live"),
            ("STATUS_POSTPONED", "post", False, "postponed"), ("STATUS_SCHEDULED", "pre", False, "scheduled"),
            ("STATUS_FINAL", "post", False, "unknown"), ("STATUS_FINAL", "post", True, "final"),
        ]:
            e = event()
            e["competitions"][0]["status"] = {"type": {"state": state, "completed": completed, "name": name}}
            with patch.object(espn, "fetch_espn_game_summary", return_value={"header": e}):
                game = espn.fetch_espn_game("NFL", 1)
            self.assertEqual(game["status"], expected)
            with patch.object(predictions, "fetch_espn_game_by_id", return_value=("NFL", game)), patch.object(store, "mark_resolved") as settle:
                predictions._resolve_finished("fan", {1: {"game_id": 1, "predicted_winner_team_id": 2}})
                self.assertEqual(settle.call_count, int(expected == "final"))
        for scores in [(0, 0), (3, 3), (None, 7)]:
            self.assertIsNone(predictions._winner_team_id(espn._event_to_game(event(score=scores), "NFL")))

    def test_store_disabled_failed_and_successful_write(self):
        payload = {"game_id": 1, "predicted_winner_team_id": 2}
        game = espn._event_to_game(event(state="pre"), "NFL")
        redis = Mock()
        redis.hget.return_value = None
        with patch.object(predictions, "fetch_espn_game_by_id", return_value=("NFL", game)), patch.object(store, "get_redis", return_value=redis):
            for enabled, failure in [(False, None), (True, OSError("write failed")), (True, None)]:
                redis.hset.side_effect = failure
                redis.hset.return_value = 0  # existing field updated
                with patch.object(store, "store_enabled", return_value=enabled):
                    response = self.client.post("/api/predictions", json=payload)
                    if not enabled or failure:
                        self.assertEqual(response.status_code, 503)
                        self.assertEqual(response.json()["detail"], "pick_storage_unavailable")
                    else:
                        self.assertEqual(response.json()["storage"], "store")
            game["status"] = "live"
            self.assertEqual(self.client.post("/api/predictions", json=payload).status_code, 409)

    def test_onboarding_no_sleep_no_stat_fanout(self):
        with patch("api.personalization._anthropic_agent", return_value=""), patch("time.sleep") as sleep:
            self.assertEqual(self.client.post("/api/personalization/generate", json={"min_seconds": 60}).status_code, 200)
            sleep.assert_not_called()
        with patch.object(espn, "_get_json", return_value={"team": {"abbreviation": "BUF"}, "athletes": [
                {"items": [{"id": i, "displayName": f"Player {i}"} for i in range(1, 60)]}]}) as read:
            self.assertEqual(len(espn.fetch_espn_team_stars("NFL", 2)), 10)
            read.assert_called_once()

    def test_previous_season_and_interception_collision(self):
        with patch.object(espn, "_current_season_year", return_value=2026), patch.object(
            espn, "_athlete_season_stats", side_effect=[{}, {"passingYards": 300}]):
            self.assertEqual(espn._fetch_athlete_stats_direct("NFL", 1)[0], "2025")
        categories = [{"name": key, "names": ["interceptions"], "values": [v]}
                      for key, v in [("passing", 14), ("defensiveinterceptions", 0)]]
        self.assertEqual(espn._flatten_athlete_stats({"categories": categories}),
                         {"passesIntercepted": 14, "interceptions": 0})

    def test_box_scores_group_by_team_player_not_column_position(self):
        def group(keys, stats):
            return {"keys": keys, "athletes": [{"athlete": {"id": "1", "displayName": "A"}, "stats": stats}]}
        groups = [group(["rushingYards", "passingYards", "passingTouchdowns"], ["-2", "—", "0"]),
                  group(["receivingYards"], ["15"])]
        for team, lines, expected in [("BUF", groups, {"Rushing yards": -2, "Passing TDs": 0, "Receiving yards": 15}),
                                      ("BOS", [group(["assists", "points"], ["4", "35"])], {"Assists": 4, "Points": 35})]:
            summary = {"boxscore": {"players": [{"team": {"abbreviation": team}, "statistics": lines}]}}
            self.assertEqual(espn.extract_box_scores(summary)[0]["stats"], expected)
            summary["header"] = event(state="in")
            with patch("api.games.fetch_espn_game_summary", return_value=summary):
                self.assertEqual(self.client.get("/api/games/1/box-score?sport=NFL").json()["players"], [])

    def test_log_metrics_no_value_for_zero_attempts_or_unfinished_game(self):
        key = "threePointFieldGoalsMade-threePointFieldGoalsAttempted"
        self.assertEqual(log_stats([key], ["4-10"])["Three-point %"], 40)
        self.assertNotIn("Three-point %", log_stats([key], ["0-0"]))
        self.assertEqual(log_stats([key], ["--"]), {})
        self.assertEqual(log_stats(["passingYards", "interceptions"], ["296", "0"])["INTs thrown"], 0)
        data = {"events": {"1": {"gameDate": "2026-12-21"}}, "seasonTypes": [{"categories": [
            {"events": [{"eventId": "1", "stats": ["4-10"]}]}]}], "names": [key]}
        self.assertEqual(game_log(data)["games"], [])
        data["events"]["1"]["gameResult"] = "W"
        self.assertEqual(game_log(data)["games"][0]["stats"]["Threes made"], 4)

    def test_full_roster_failure_empty_and_backups(self):
        path = "/api/teams/12/players?sport=NFL&full=true"
        with patch.object(espn, "_get_json", side_effect=httpx.ConnectError("offline")):
            self.assertEqual(self.client.get(path).status_code, 503)
        with patch.object(espn, "_get_json", return_value={"athletes": []}):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json(), [])
        rows = [{"id": i, "displayName": str(i), "position": {"abbreviation": "QB"}} for i in range(1, 85)]
        with patch.object(espn, "_get_json", return_value={"athletes": [{"items": rows}]}) as read:
            self.assertEqual({p["id"] for p in self.client.get(path).json()}, set(range(1, 85)))
            read.assert_called_once()

    def test_player_metrics_by_role_and_attempts(self):
        nba = log_stats(["points", "steals", "fouls", "blocks", "fieldGoalsMade-fieldGoalsAttempted",
                         "freeThrowsMade-freeThrowsAttempted"], ["22", "0", "5", "-", "7-20", "0-0"])
        self.assertEqual(nba["Personal fouls"], 5)
        self.assertEqual(nba["Steals"], 0)
        self.assertEqual(nba["Field goal %"], 35)
        self.assertNotIn("Free throw %", nba)
        self.assertNotIn("Blocks", nba)
        qb = ["passingAttempts", "completions", "sacks", "passingYards"]
        self.assertEqual(log_stats(qb, ["28", "21", "2", "221"])["Completion %"], 75)
        self.assertNotIn("Completion %", log_stats(qb, ["0", "0"]))
        defense = log_stats(["fumblesForced", "passesDefended", "sacks", "interceptions"], ["-", "1", ".5", "0"])
        self.assertEqual(defense, {"Passes defended": 1, "Sacks": .5, "Interceptions": 0})
        kick = log_stats(["fieldGoalsMade-fieldGoalAttempts"], ["2-3"])
        self.assertEqual(kick["Field goal %"], 66.7)

    def test_no_redis_profile_disables_scoring(self):
        self.assertFalse(self.client.get("/api/users/me").json()["scoring_available"])
