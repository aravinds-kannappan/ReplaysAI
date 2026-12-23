"""Small ESPN public API helpers for real ESPN team/player/game data."""
from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date as date_cls, datetime, timedelta
from typing import Optional
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

import httpx

ESPN_SITE_BASE = "https://site.api.espn.com/apis/site/v2/sports"
ESPN_WEB_BASE = "https://site.web.api.espn.com/apis/common/v3/sports"
ESPN_CORE_BASE = "https://sports.core.api.espn.com/v2/sports"

LEAGUE_KEYS = {
    "NBA": {"sport": "basketball", "league": "nba"},
    "NFL": {"sport": "football", "league": "nfl"},
}

NBA_SEASON_WINDOWS = {
    "2015-16": (date_cls(2015, 10, 27), date_cls(2016, 6, 19)),
    "2016-17": (date_cls(2016, 10, 25), date_cls(2017, 6, 12)),
    "2017-18": (date_cls(2017, 10, 17), date_cls(2018, 6, 8)),
    "2018-19": (date_cls(2018, 10, 16), date_cls(2019, 6, 13)),
    "2019-20": (date_cls(2019, 10, 22), date_cls(2020, 10, 11)),
    "2020-21": (date_cls(2020, 12, 22), date_cls(2021, 7, 22)),
    "2021-22": (date_cls(2021, 10, 19), date_cls(2022, 6, 16)),
    "2022-23": (date_cls(2022, 10, 18), date_cls(2023, 6, 12)),
    "2023-24": (date_cls(2023, 10, 24), date_cls(2024, 6, 17)),
    "2024-25": (date_cls(2024, 10, 22), date_cls(2025, 6, 30)),
    "2025-26": (date_cls(2025, 10, 21), date_cls(2026, 6, 30)),
}


# Warm serverless instances reuse this cache, so repeat dashboard loads avoid
# re-hitting ESPN for every season window.
_CACHE_TTL_SECONDS = 60.0
_CACHE_MAX_ENTRIES = 256
_cache: dict[str, tuple[float, dict]] = {}
_cache_lock = threading.Lock()


def _get_json(url: str, params: Optional[dict] = None) -> dict:
    full_url = f"{url}?{urlencode(params)}" if params else url
    now = time.monotonic()
    ttl = _CACHE_TTL_SECONDS
    if url.endswith(("/scoreboard", "/summary")):
        key = (params or {}).get("dates", "")
        month = datetime.now(ZoneInfo("America/New_York")).strftime("%Y%m")
        ttl = 1800 if key and key[:6] < month else 20
    with _cache_lock:
        hit = _cache.get(full_url)
        if hit and now - hit[0] < ttl:
            return hit[1]

    response = httpx.get(
        full_url,
        headers={"User-Agent": "ReplaysAI/1.0"},
        timeout=6,
        follow_redirects=True,
    )
    response.raise_for_status()
    data = response.json()
    # Historical month payloads include large odds, broadcast and leader blocks.
    # Cache only the scoreboard projection we consume, not 30 full NBA months.
    if url.endswith("/scoreboard"):
        if not isinstance(data.get("events"), list):
            raise ValueError("Missing ESPN events")
        events = []
        for event in data["events"]:
            try:
                events.append(_compact_event(event))
            except (TypeError, AttributeError, IndexError):
                events.append({})  # mark the page partial and preserve valid games
        data = {"events": events}

    with _cache_lock:
        if len(_cache) >= _CACHE_MAX_ENTRIES:
            for stale_key, _ in sorted(_cache.items(), key=lambda item: item[1][0])[: _CACHE_MAX_ENTRIES // 4]:
                _cache.pop(stale_key, None)
        _cache[full_url] = (now, data)
    return data


def _compact_event(event: dict) -> dict:
    competition = (event.get("competitions") or [{}])[0]
    competitors = []
    for side in competition.get("competitors") or []:
        team = side.get("team") or {}
        competitors.append({
            "id": side.get("id"), "homeAway": side.get("homeAway"), "score": side.get("score"),
            "team": {k: team.get(k) for k in ("id", "displayName", "shortDisplayName", "abbreviation", "name", "logo")},
        })
    return {
        "id": event.get("id"), "date": event.get("date"), "season": event.get("season"),
        "status": event.get("status"),
        "competitions": [{"status": competition.get("status"), "competitors": competitors}],
    }


def get_league_keys(sport: str) -> dict[str, str]:
    return LEAGUE_KEYS[sport.upper()]


def fetch_espn_teams(sport: str) -> list[dict]:
    keys = get_league_keys(sport)
    sport_key = sport.upper()
    try:
        data = _get_json(f"{ESPN_SITE_BASE}/{keys['sport']}/{keys['league']}/teams")
        league = (data.get("sports") or [{}])[0].get("leagues", [{}])[0]
    except Exception:
        return []
    teams = []

    for item in league.get("teams", []):
        team = item.get("team", {})
        if not team.get("id"):
            continue
        teams.append({
            "id": int(team.get("id")),
            "external_id": str(team.get("id")),
            "name": team.get("displayName") or team.get("name"),
            "abbreviation": team.get("abbreviation"),
            "sport": sport_key,
            "conference": "",
            "division": "",
            "logo": (team.get("logos") or [{}])[0].get("href"),
            "color": team.get("color"),
        })
    return teams


def _parse_espn_datetime(raw: str | None) -> str | None:
    if not raw:
        return None
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).isoformat()
    except ValueError:
        return None


def _status_from_event(event: dict) -> str:
    competition = (event.get("competitions") or [{}])[0]
    status = (competition.get("status") or event.get("status") or {}).get("type") or {}
    name = (status.get("name") or "").lower()
    state = (status.get("state") or "").lower()
    for flag in ("postponed", "canceled", "cancelled", "suspended", "delayed"):
        if flag in name:
            return flag
    if state == "in" or name in {"in", "live", "inprogress"} or "in_progress" in name:
        return "live"
    if state == "pre" or "scheduled" in name:
        return "scheduled"
    if status.get("completed") is True or (
        status.get("completed") is None and (name in {"final", "status_final", "post"} or state == "post")
    ):
        return "final"
    return "unknown"


def _score_value(raw: object) -> int | None:
    try:
        if raw in (None, ""):
            return None
        if isinstance(raw, dict):
            raw = raw.get("value")
        value = float(str(raw))
        return int(value) if value.is_integer() and value >= 0 else None
    except (TypeError, ValueError):
        return None


def _team_from_competitor(competitor: dict, sport: str) -> dict:
    team = competitor.get("team") or {}
    external_id = team.get("id") or competitor.get("id") or "0"
    return {
        "id": int(external_id),
        "external_id": str(external_id),
        "name": team.get("displayName") or team.get("shortDisplayName") or team.get("name"),
        "abbreviation": team.get("abbreviation") or team.get("shortDisplayName"),
        "logo": team.get("logo") or (team.get("logos") or [{}])[0].get("href"),
        "sport": sport.upper(),
    }


def _event_to_game(event: dict, sport: str) -> dict | None:
    competitions = event.get("competitions") or []
    if not competitions:
        return None
    competitors = competitions[0].get("competitors") or []
    home = next((c for c in competitors if c.get("homeAway") == "home"), None)
    away = next((c for c in competitors if c.get("homeAway") == "away"), None)
    if not home or not away:
        return None

    event_id = str(event.get("id") or "")
    if not event_id:
        return None

    status = _status_from_event(event)
    scored = status in {"final", "live"}
    home_team = _team_from_competitor(home, sport)
    away_team = _team_from_competitor(away, sport)
    return {
        "id": int(event_id),
        "external_id": event_id,
        "sport": sport.upper(),
        "status": status,
        "detail": ((competitions[0].get("status") or event.get("status") or {}).get("type") or {}).get("shortDetail"),
        "season_year": (event.get("season") or {}).get("year"),
        "season_type": (event.get("season") or {}).get("type"),
        "game_date": _parse_espn_datetime(event.get("date")),
        "home_team": {"id": home_team["id"], "name": home_team["name"], "abbreviation": home_team["abbreviation"], "logo": home_team["logo"]},
        "away_team": {"id": away_team["id"], "name": away_team["name"], "abbreviation": away_team["abbreviation"], "logo": away_team["logo"]},
        "home_score": _score_value(home.get("score")) if scored else None,
        "away_score": _score_value(away.get("score")) if scored else None,
        "video_url": None,
    }


def _nfl_season_windows(seasons: int) -> list[tuple[str, date_cls, date_cls]]:
    today = date_cls.today()
    start_year = today.year if today.month >= 8 else today.year - 1
    windows = []
    for year in range(start_year - seasons + 1, start_year + 1):
        windows.append((str(year), date_cls(year, 9, 1), date_cls(year + 1, 2, 28)))
    return windows


def _season_windows(sport: str, seasons: int) -> list[tuple[str, date_cls, date_cls]]:
    if sport.upper() == "NBA":
        windows = dict(NBA_SEASON_WINDOWS)
        # Keep the current season covered even after the hardcoded table ends,
        # so the feed never goes stale at a season boundary.
        today = date_cls.today()
        start_year = today.year if today.month >= 9 else today.year - 1
        label = f"{start_year}-{str(start_year + 1)[-2:]}"
        if label not in windows:
            windows[label] = (date_cls(start_year, 10, 1), date_cls(start_year + 1, 6, 30))
        return [(label, start, end) for label, (start, end) in list(windows.items())[-seasons:]]
    return _nfl_season_windows(seasons)


@dataclass
class GameBatch:
    games: list[dict]
    failed: list[str]


def _scoreboard_page(sport: str, date: str | None, limit: int) -> GameBatch:
    keys = get_league_keys(sport)
    params = {"limit": min(max(limit, 1), 1000)}
    if date:
        params["dates"] = date.replace("-", "") if len(date) == 10 else date
    data = _get_json(f"{ESPN_SITE_BASE}/{keys['sport']}/{keys['league']}/scoreboard", params)
    if not isinstance(data.get("events"), list):
        raise ValueError("Missing ESPN events")
    games = []
    for event in data["events"]:
        try:
            game = _event_to_game(event, sport)
            if game and game["game_date"]:
                games.append(game)
        except (TypeError, ValueError, AttributeError):
            continue
    if data["events"] and not games:
        raise ValueError("No readable ESPN events")
    incomplete = len(games) != len(data["events"]) or len(data["events"]) >= limit
    return GameBatch(games[:limit], [date or "current"] if incomplete else [])


def fetch_espn_scoreboard(sport: str, date: str | None = None, limit: int = 20) -> list[dict]:
    return _scoreboard_page(sport, date, limit).games


def calendar_page(sport: str, period: str) -> GameBatch:
    """Direct YYYY-MM or YYYY-MM-DD lookup. ESPN buckets games by Eastern date."""
    key = period.replace("-", "")
    page = _scoreboard_page(sport, key, 400)
    unique = {}
    for game in page.games:
        day = eastern_day(game["game_date"])
        if day.startswith(period):
            unique[game["id"]] = game
        elif not page.failed:
            page.failed.append(period)
    return GameBatch(sorted(unique.values(), key=lambda g: g["game_date"]), page.failed)


def eastern_day(date: str) -> str:
    return datetime.fromisoformat(date).astimezone(ZoneInfo("America/New_York")).date().isoformat()


def _months(start: date_cls, end: date_cls, count: int) -> list[str]:
    months = []
    while end >= start and len(months) < count:
        months.append(end.strftime("%Y%m"))
        end = end.replace(day=1) - timedelta(days=1)
    return months


def load_scoreboards(sport: str, date: str | None = None, seasons: int = 1) -> GameBatch:
    """Merge ESPN's current board and calendar months, retaining successful slices.

    ESPN rejects hyphenated ranges, even a single day expressed as a range.
    YYYYMM with an explicit limit covers a busy NBA month (default is 100).
    This is the recent feed. The game archive uses calendar_page independently.
    """
    sport = sport.upper()
    today = datetime.now(ZoneInfo("America/New_York")).date()
    dates = [date]
    if not date:
        windows = [w for w in _season_windows(sport, seasons + 1) if w[1] <= today]
        for i, (_, start, end) in enumerate(reversed(windows[-seasons:])):
            dates.extend(_months(start, min(today, end), 6 if not i and sport == "NFL" else 3))

    def read(key: str | None):
        try:
            return _scoreboard_page(sport, key, 400 if key else 50)
        except (httpx.HTTPError, ValueError, TypeError, AttributeError) as exc:
            logging.warning("ESPN %s scoreboard %s failed: %s", sport, key, type(exc).__name__)
            return None

    by_id = {}
    failed = []
    with ThreadPoolExecutor(max_workers=min(5, len(dates))) as pool:
        for key, rows in zip(dates, pool.map(read, dates)):
            if rows is None:
                failed.append(key or "current")
                continue
            failed.extend(rows.failed)
            for row in rows.games:
                # Never replace a current in-progress score with a cached month.
                existing = by_id.get(row["id"])
                priority = {"live": 1, "final": 2}
                if not existing or (existing["status"] == "scheduled" and priority.get(row["status"], 0)):
                    by_id[row["id"]] = row
    return GameBatch(list(by_id.values()), failed)


def recent_games(games: list[dict], limit: int) -> list[dict]:
    """Keep live games first, nearest fixtures and most recent finals within budget."""
    def kickoff(game):
        return game.get("game_date") or ""
    live = sorted((g for g in games if g["status"] == "live"), key=kickoff)
    played = sorted((g for g in games if g["status"] == "final"), key=kickoff, reverse=True)
    others = sorted((g for g in games if g["status"] not in {"live", "final"}), key=kickoff)
    slots = max(0, limit - len(live))
    n = min(len(others), max(slots // 4, slots - len(played)))
    return (live + played[:slots - n] + others[:n])[:limit]


def fetch_espn_games(sport: str, date: str | None = None, limit: int = 20, seasons: int = 1) -> list[dict]:
    games = load_scoreboards(sport, date, seasons).games
    if date or seasons == 1:
        return recent_games(games, limit)
    # Preserve historical representation even when recent results fill the page.
    buckets = {}
    for game in games:
        buckets.setdefault(game.get("season_year"), []).append(game)
    quota = max(1, limit // max(len(buckets), 1))
    sample = [g for group in buckets.values() for g in recent_games(group, quota)]
    seen = {g["id"] for g in sample}
    rest = [g for g in games if g["id"] not in seen]
    return (sample + recent_games(rest, max(0, limit - len(sample))))[:limit]


def fetch_espn_team_schedule(sport: str, team_id: str | int, limit: int = 24) -> list[dict]:
    """A single team's games from ESPN's team-schedule endpoint.

    The league-wide recent-games window only surfaces teams that played in the
    last day or two, so a fan's team can be missing entirely (e.g. eliminated
    from the playoffs). Pulling the team's own schedule guarantees their recent
    games are available for reels, broadcasts and newsletters.

    """
    keys = get_league_keys(sport)
    url = f"{ESPN_SITE_BASE}/{keys['sport']}/{keys['league']}/teams/{team_id}/schedule"
    year = _current_season_year(sport)
    games_by_id: dict[int, dict] = {}

    def _load(params: Optional[dict]) -> None:
        try:
            data = _get_json(url, params)
        except Exception:
            return
        for event in data.get("events", []):
            game = _event_to_game(event, sport)
            if game:
                games_by_id.setdefault(game["id"], game)

    # Default view = current postseason for playoff teams; the explicit regular
    # season query always returns games (including teams that missed the
    # playoffs and so have an empty default view, e.g. Golden State).
    _load(None)
    _load({"season": year, "seasontype": 2})
    if not any(g.get("status") in ("final", "live") for g in games_by_id.values()):
        # Deep offseason before the new season is populated — use last season.
        _load({"season": year - 1, "seasontype": 3})
        _load({"season": year - 1, "seasontype": 2})

    games = sorted(games_by_id.values(), key=lambda g: g.get("game_date") or "", reverse=True)
    return games[:limit]


def fetch_espn_game_summary(sport: str, event_id: str | int) -> dict:
    keys = get_league_keys(sport)
    return _get_json(
        f"{ESPN_SITE_BASE}/{keys['sport']}/{keys['league']}/summary",
        {"event": str(event_id)},
    )


def fetch_espn_game(sport: str, event_id: str | int) -> dict | None:
    summary = fetch_espn_game_summary(sport, event_id)
    header = summary.get("header") or {}
    competitions = header.get("competitions") or []
    event = {
        "id": str(event_id),
        "date": competitions[0].get("date") if competitions else None,
        "status": header.get("status"),
        "season": header.get("season"),
        "competitions": competitions,
    }
    return _event_to_game(event, sport)


def fetch_espn_game_by_id(event_id: str | int, sports: tuple[str, ...] = ("NBA", "NFL")) -> tuple[str, dict] | None:
    for sport in sports:
        try:
            game = fetch_espn_game(sport, event_id)
        except Exception:
            game = None
        if game:
            return sport, game
    return None


def fetch_espn_summary_by_id(event_id: str | int, sports: tuple[str, ...] = ("NBA", "NFL")) -> tuple[str, dict] | None:
    for sport in sports:
        try:
            summary = fetch_espn_game_summary(sport, event_id)
        except Exception:
            summary = None
        if summary and summary.get("header"):
            return sport, summary
    return None


def classify_play_description(description: str, sport: str) -> str:
    text = description.lower()
    if sport.upper() == "NFL":
        if "touchdown" in text:
            return "touchdown"
        if "intercept" in text:
            return "interception"
        if "sack" in text:
            return "sack"
        if "field goal" in text:
            return "field_goal"
        if "fumble" in text:
            return "turnover"
        if "pass" in text:
            return "pass"
        if "rush" in text or "run" in text:
            return "rush"
        return "other"

    if "dunk" in text:
        return "dunk"
    if "3pt" in text or "three point" in text or "three-pointer" in text:
        return "three_pointer"
    if "block" in text:
        return "block"
    if "steal" in text:
        return "steal"
    if "turnover" in text:
        return "turnover"
    if "free throw" in text:
        return "free_throw"
    if "assist" in text:
        return "assist"
    if "jump shot" in text or "layup" in text or "makes" in text:
        return "shot"
    return "other"


def extract_summary_plays(summary: dict, sport: str, limit: int = 200) -> list[dict]:
    raw_plays: list[dict] = []
    raw_plays.extend(summary.get("plays") or [])
    for drive in (summary.get("drives") or {}).get("previous", []):
        raw_plays.extend(drive.get("plays") or [])

    plays = []
    for index, play in enumerate(raw_plays[:limit]):
        description = str(play.get("text") or play.get("description") or "").strip()
        if not description:
            continue
        period_data = play.get("period") or {}
        clock_data = play.get("clock") or {}
        plays.append({
            "id": index + 1,
            "period": period_data.get("number", 1) if isinstance(period_data, dict) else 1,
            "clock": clock_data.get("displayValue", "") if isinstance(clock_data, dict) else "",
            "play_type": classify_play_description(description, sport),
            "description": description[:500],
            "home_score": _score_value(play.get("homeScore")),
            "away_score": _score_value(play.get("awayScore")),
            "player": None,
        })
    return plays


def extract_summary_highlights(summary: dict, sport: str) -> list[dict]:
    highlight_types = {
        "dunk", "three_pointer", "block", "steal", "touchdown",
        "interception", "sack", "field_goal", "turnover",
    }
    highlights = []
    for index, play in enumerate(extract_summary_plays(summary, sport, limit=200)):
        if play["play_type"] in highlight_types:
            highlights.append({
                "timestamp": float(index * 35),
                "play_type": play["play_type"],
                "confidence": 0.72,
            })
    return highlights[:16]


def extract_summary_leaders(summary: dict) -> list[dict]:
    """Top statistical performers per team from a game summary."""
    rows = []
    for team_block in summary.get("leaders") or []:
        team = ((team_block.get("team") or {}).get("abbreviation")
                or (team_block.get("team") or {}).get("displayName") or "")
        for category in team_block.get("leaders") or []:
            label = category.get("displayName") or category.get("name") or ""
            for leader in (category.get("leaders") or [])[:1]:
                athlete = (leader.get("athlete") or {}).get("displayName")
                value = leader.get("displayValue")
                if athlete and value:
                    rows.append({
                        "team": team,
                        "category": label,
                        "player": athlete,
                        "stat_line": value,
                    })
    return rows


def extract_summary_videos(summary: dict) -> list[dict]:
    """Real highlight video clips (MP4 on ESPN's CDN) attached to a game summary."""
    clips = []
    for video in summary.get("videos") or []:
        links = video.get("links") or {}
        source = links.get("source") or {}
        # HLS first: ESPN's direct MP4 variants 500 on Akamai, while the HLS
        # playlists stream publicly with permissive CORS.
        href = (
            (source.get("HLS") or {}).get("href")
            or (source.get("HD") or {}).get("href")
            or source.get("href")
            or ((links.get("mobile") or {}).get("source") or {}).get("href")
        )
        if not href:
            continue
        clips.append({
            "id": str(video.get("id") or len(clips) + 1),
            "headline": video.get("headline") or "",
            "description": video.get("description") or "",
            "duration": int(video.get("duration") or 0),
            "url": href,
            "thumbnail": video.get("thumbnail") or "",
        })
    return clips


_NBA_STAT_LINE = [
    ("avgPoints", "PPG"), ("avgRebounds", "RPG"), ("avgAssists", "APG"),
    ("avgSteals", "SPG"), ("avgBlocks", "BPG"), ("gamesPlayed", "GP"),
]

# Position-specific NFL stat lines — shown for the player's actual position
_NFL_STAT_LINE_QB = [
    ("passingYards", "Pass Yds"), ("passingTouchdowns", "Pass TD"),
    ("completionPct", "Comp%"), ("rushingYards", "Rush Yds"), ("passesIntercepted", "INT thrown"),
]
_NFL_STAT_LINE_RB = [
    ("rushingYards", "Rush Yds"), ("rushingTouchdowns", "Rush TD"),
    ("rushingYardsPerCarry", "Yds/Car"), ("receptions", "Rec"), ("receivingYards", "Rec Yds"),
]
_NFL_STAT_LINE_WR_TE = [
    ("receptions", "Rec"), ("receivingYards", "Rec Yds"), ("receivingTouchdowns", "Rec TD"),
    ("receivingYardsPerReception", "Yds/Rec"), ("targets", "Tgts"),
]
_NFL_STAT_LINE_DL_LB = [
    ("totalTackles", "Tackles"), ("sacks", "Sacks"), ("tacklesForLoss", "TFL"),
    ("quarterbackHits", "QB Hits"), ("interceptions", "INT"),
]
_NFL_STAT_LINE_DB = [
    ("interceptions", "INT"), ("passesDefended", "PD"), ("totalTackles", "Tackles"),
    ("sacks", "Sacks"), ("forcedFumbles", "FF"),
]
_NFL_STAT_LINE_GENERIC = [
    ("passingYards", "Pass Yds"), ("passingTouchdowns", "Pass TD"),
    ("rushingYards", "Rush Yds"), ("rushingTouchdowns", "Rush TD"),
    ("receivingYards", "Rec Yds"), ("receivingTouchdowns", "Rec TD"),
    ("totalTackles", "Tackles"), ("sacks", "Sacks"), ("interceptions", "INT"),
]

TEAM_STAR_PRIORITY = {
    "NBA": {
        "BOS": ["Jayson Tatum", "Jaylen Brown", "Derrick White", "Payton Pritchard", "Sam Hauser"],
        "LAL": ["LeBron James", "Luka Doncic", "Austin Reaves", "Rui Hachimura"],
        "GS": ["Stephen Curry", "Jimmy Butler III", "Draymond Green", "Brandin Podziemski"],
        "NY": ["Jalen Brunson", "Karl-Anthony Towns", "OG Anunoby", "Mikal Bridges", "Josh Hart"],
        "OKC": ["Shai Gilgeous-Alexander", "Jalen Williams", "Chet Holmgren", "Luguentz Dort"],
        "DEN": ["Nikola Jokic", "Jamal Murray", "Aaron Gordon", "Michael Porter Jr."],
        "MIN": ["Anthony Edwards", "Julius Randle", "Rudy Gobert", "Jaden McDaniels"],
        "MIL": ["Giannis Antetokounmpo", "Damian Lillard", "Khris Middleton", "Brook Lopez"],
        "DAL": ["Anthony Davis", "Kyrie Irving", "Klay Thompson", "Dereck Lively II"],
        "PHX": ["Devin Booker", "Kevin Durant", "Bradley Beal"],
        "CLE": ["Donovan Mitchell", "Evan Mobley", "Darius Garland", "Jarrett Allen"],
        "PHI": ["Joel Embiid", "Tyrese Maxey", "Paul George", "Jared McCain"],
        "MIA": ["Bam Adebayo", "Tyler Herro", "Andrew Wiggins"],
        "LAC": ["Kawhi Leonard", "James Harden", "Ivica Zubac"],
        "SAS": ["Victor Wembanyama", "De'Aaron Fox", "Devin Vassell", "Stephon Castle"],
        "ORL": ["Paolo Banchero", "Franz Wagner", "Jalen Suggs"],
        "HOU": ["Alperen Sengun", "Jalen Green", "Amen Thompson", "Jabari Smith Jr."],
        "MEM": ["Ja Morant", "Jaren Jackson Jr.", "Desmond Bane"],
        "IND": ["Tyrese Haliburton", "Pascal Siakam", "Bennedict Mathurin", "Myles Turner"],
        "NO": ["Zion Williamson", "Trey Murphy III", "CJ McCollum", "Herbert Jones"],
        "ATL": ["Trae Young", "Jalen Johnson", "Dyson Daniels", "De'Andre Hunter"],
        "TOR": ["Scottie Barnes", "Brandon Ingram", "RJ Barrett", "Immanuel Quickley"],
        "CHA": ["LaMelo Ball", "Brandon Miller", "Miles Bridges", "Mark Williams"],
        "DET": ["Cade Cunningham", "Jalen Duren", "Ausar Thompson", "Jaden Ivey"],
        "CHI": ["Coby White", "Josh Giddey", "Nikola Vucevic", "Matas Buzelis"],
        "SAC": ["Domantas Sabonis", "Zach LaVine", "DeMar DeRozan", "Keegan Murray"],
        "POR": ["Scoot Henderson", "Shaedon Sharpe", "Deni Avdija", "Jerami Grant"],
        "UTAH": ["Lauri Markkanen", "Keyonte George", "Walker Kessler", "Collin Sexton"],
        "WSH": ["Bilal Coulibaly", "Alex Sarr", "Jordan Poole", "Corey Kispert"],
        "BKN": ["Cam Thomas", "Nic Claxton", "Cameron Johnson"],
    },
    "NFL": {
        "BUF": ["Josh Allen", "James Cook III", "Keon Coleman", "Khalil Shakir", "Dalton Kincaid"],
        "KC": ["Patrick Mahomes", "Travis Kelce", "Rashee Rice", "Chris Jones", "Xavier Worthy"],
        "BAL": ["Lamar Jackson", "Derrick Henry", "Zay Flowers", "Mark Andrews", "Roquan Smith"],
        "CIN": ["Joe Burrow", "Ja'Marr Chase", "Tee Higgins", "Trey Hendrickson"],
        "DET": ["Jared Goff", "Jahmyr Gibbs", "Amon-Ra St. Brown", "Sam LaPorta", "Aidan Hutchinson"],
        "PHI": ["Jalen Hurts", "Saquon Barkley", "A.J. Brown", "DeVonta Smith", "Jalen Carter"],
        "SF": ["Brock Purdy", "Christian McCaffrey", "George Kittle", "Deebo Samuel", "Nick Bosa"],
        "DAL": ["Dak Prescott", "CeeDee Lamb", "Micah Parsons", "George Pickens"],
        "CHI": ["Caleb Williams", "DJ Moore", "Rome Odunze", "Cole Kmet", "D'Andre Swift"],
        "CAR": ["Bryce Young", "Chuba Hubbard", "Tetairoa McMillan", "Xavier Legette", "Jaycee Horn"],
        "HOU": ["C.J. Stroud", "Nico Collins", "Joe Mixon", "Will Anderson Jr.", "Danielle Hunter"],
        "LAC": ["Justin Herbert", "Ladd McConkey", "Keenan Allen", "Derwin James Jr."],
        "LAR": ["Matthew Stafford", "Puka Nacua", "Davante Adams", "Kyren Williams", "Jared Verse"],
        "GB": ["Jordan Love", "Josh Jacobs", "Romeo Doubs", "Christian Watson", "Rashan Gary"],
        "MIN": ["Justin Jefferson", "Jordan Addison", "T.J. Hockenson", "J.J. McCarthy"],
        "MIA": ["Tua Tagovailoa", "Tyreek Hill", "Jaylen Waddle", "De'Von Achane", "Jalen Ramsey"],
        "NYJ": ["Garrett Wilson", "Breece Hall", "Sauce Gardner", "Quinnen Williams"],
        "NYG": ["Malik Nabers", "Dexter Lawrence II", "Brian Burns", "Tyrone Tracy Jr."],
        "WAS": ["Jayden Daniels", "Terry McLaurin", "Deebo Samuel", "Zach Ertz"],
        "ATL": ["Michael Penix Jr.", "Bijan Robinson", "Drake London", "Kyle Pitts"],
        "TB": ["Baker Mayfield", "Mike Evans", "Bucky Irving", "Antoine Winfield Jr."],
        "SEA": ["Sam Darnold", "Jaxon Smith-Njigba", "Kenneth Walker III", "Devon Witherspoon"],
        "DEN": ["Bo Nix", "Courtland Sutton", "Pat Surtain II", "Nik Bonitto"],
        "PIT": ["T.J. Watt", "DK Metcalf", "George Pickens", "Najee Harris"],
        "LV": ["Brock Bowers", "Ashton Jeanty", "Maxx Crosby", "Jakobi Meyers"],
        "IND": ["Anthony Richardson", "Jonathan Taylor", "Michael Pittman Jr.", "DeForest Buckner"],
        "JAX": ["Trevor Lawrence", "Brian Thomas Jr.", "Travis Etienne Jr.", "Josh Hines-Allen"],
        "TEN": ["Cam Ward", "Tony Pollard", "Calvin Ridley", "Jeffery Simmons"],
        "NO": ["Chris Olave", "Alvin Kamara", "Tyrann Mathieu", "Demario Davis"],
        "CLE": ["Myles Garrett", "Jerry Jeudy", "David Njoku", "Denzel Ward"],
        "NE": ["Drake Maye", "Stefon Diggs", "Rhamondre Stevenson", "Christian Gonzalez"],
        "ARI": ["Kyler Murray", "Marvin Harrison Jr.", "Trey McBride", "Budda Baker"],
    },
}


def _flatten_athlete_stats(item: dict, names_by_cat: dict[str, list[str]] | None = None) -> dict[str, float]:
    categories = item.get("categories", [])
    names_by_cat = names_by_cat or {cat.get("name"): cat.get("names", []) for cat in categories}
    flat: dict[str, float] = {}
    for cat in categories:
        for name, value in zip(names_by_cat.get(cat.get("name"), []), cat.get("values", [])):
            if isinstance(value, (int, float)):
                if name == "interceptions" and cat.get("name") == "passing":
                    name = "passesIntercepted"
                flat[name] = value
    return flat


def _fetch_byathlete_pages(sport: str, max_pages: int = 12) -> tuple[list[dict], dict[str, list[str]], str | None]:
    keys = get_league_keys(sport)
    items: list[dict] = []
    names_by_cat: dict[str, list[str]] = {}
    season = None
    page = 1
    total_pages = 1
    while page <= min(total_pages, max_pages):
        data = _get_json(
            f"{ESPN_WEB_BASE}/{keys['sport']}/{keys['league']}/statistics/byathlete",
            {"limit": 100, "page": page},
        )
        if not names_by_cat:
            season = (data.get("requestedSeason") or {}).get("displayName")
            names_by_cat = {c.get("name"): c.get("names", []) for c in data.get("categories", [])}
        items.extend(data.get("athletes", []))
        total_pages = int((data.get("pagination") or {}).get("pages") or total_pages)
        page += 1
    return items, names_by_cat, season


def _fallback_roster_score(sport: str, player: dict, position_seen: dict[str, int], index: int) -> float:
    position = str(player.get("position") or "").upper()
    ordinal = position_seen.get(position, 0)
    position_seen[position] = ordinal + 1

    if sport.upper() == "NBA":
        # ESPN's NBA roster page is usually already star-skewed. Keep that
        # order as the main fallback signal.
        return 1000 - index

    base = {
        "QB": 100,
        "RB": 88,
        "WR": 84,
        "TE": 78,
        "DE": 72,
        "EDGE": 72,
        "LB": 70,
        "CB": 68,
        "S": 66,
        "FS": 66,
        "SS": 66,
        "K": 45,
    }.get(position, 50)
    duplicate_penalty = {
        "QB": 95,
        "RB": 18,
        "WR": 12,
        "TE": 14,
        "K": 40,
    }.get(position, 6)
    return base - ordinal * duplicate_penalty - index * 0.01


def _presentation_players(sport: str, team_abbr: str, ranked: list[dict], limit: int) -> list[dict]:
    priority = {
        name.lower(): index
        for index, name in enumerate(TEAM_STAR_PRIORITY.get(sport.upper(), {}).get(team_abbr.upper(), []))
    }
    ordered = sorted(
        ranked,
        key=lambda p: (
            priority.get(str(p.get("name") or "").lower(), 999),
            -p.get("_score", 0),
            str(p.get("name") or ""),
        ),
    )
    cleaned = []
    qb_seen = False
    for player in ordered:
        position = str(player.get("position") or "").upper()
        name = str(player.get("name") or "")
        if sport.upper() == "NFL" and position == "QB":
            if qb_seen and name.lower() not in priority:
                continue
            qb_seen = True
        if player.get("id") in {p.get("id") for p in cleaned}:
            continue
        player = dict(player)
        player.pop("_score", None)
        cleaned.append(player)
        if len(cleaned) >= limit:
            break
    return cleaned


# Broader, sport-agnostic fallback labels so a player who is found but whose
# production sits outside the curated stat line still shows real averages
# instead of "not published".
_FALLBACK_STAT_LABELS: dict[str, str] = {
    "avgPoints": "PPG", "avgRebounds": "RPG", "avgAssists": "APG", "avgSteals": "SPG",
    "avgBlocks": "BPG", "avgMinutes": "MPG", "points": "PTS", "rebounds": "REB", "assists": "AST",
    "passingYards": "Pass Yds", "passingTouchdowns": "Pass TD", "rushingYards": "Rush Yds",
    "rushingTouchdowns": "Rush TD", "receivingYards": "Rec Yds", "receivingTouchdowns": "Rec TD",
    "receptions": "Rec", "totalTackles": "Tackles", "sacks": "Sacks", "interceptions": "INT",
    "fieldGoalsMade": "FGM", "completions": "Comp", "gamesPlayed": "GP",
}


def _fallback_line(flat: dict[str, float]) -> list[dict]:
    """Up to 5 of a player's most meaningful numeric stats, for athletes who fall
    outside the curated per-sport stat line."""
    line = []
    for key, label in _FALLBACK_STAT_LABELS.items():
        value = flat.get(key)
        if value is not None:
            line.append({"label": label, "value": round(value, 1) if isinstance(value, float) else value})
        if len(line) >= 5:
            break
    return line


def _nfl_line_from_flat(flat: dict[str, float]) -> list[dict]:
    """Position-appropriate NFL stat line inferred from the stats themselves.

    Used for athletes resolved via the per-athlete endpoint, where the position
    label isn't on hand. Picking a spec from the dominant production avoids
    noise like a "1 tackle" stat showing up on a running back's line.
    """
    passing = flat.get("passingYards") or 0
    rushing = flat.get("rushingYards") or 0
    receiving = flat.get("receivingYards") or 0
    defense = (flat.get("totalTackles") or 0) + (flat.get("sacks") or 0)
    if passing >= 200:
        spec = _NFL_STAT_LINE_QB
    elif receiving and receiving >= rushing:
        spec = _NFL_STAT_LINE_WR_TE
    elif rushing:
        spec = _NFL_STAT_LINE_RB
    elif defense:
        spec = _NFL_STAT_LINE_DL_LB
    else:
        spec = _NFL_STAT_LINE_GENERIC
    line = []
    for name, label in spec:
        value = flat.get(name)
        if value is not None:
            line.append({"label": label, "value": round(value, 1) if isinstance(value, float) else value})
    return line or _fallback_line(flat)


def _current_season_year(sport: str) -> int:
    """Season year ESPN tags the current season with (NFL by start year, NBA by
    end year)."""
    today = date_cls.today()
    if sport.upper() == "NFL":
        return today.year if today.month >= 8 else today.year - 1
    return today.year + 1 if today.month >= 9 else today.year


def _fetch_athlete_stats_direct(sport: str, athlete_id: int) -> tuple[str | None, dict[str, float]]:
    year = _current_season_year(sport)
    for season in (year, year - 1):
        flat = _athlete_season_stats(sport, athlete_id, season)
        if flat:
            label = str(season) if sport == "NFL" else f"{season - 1}-{str(season)[-2:]}"
            return label, flat
    return None, {}


def _athlete_season_stats(sport: str, athlete_id: int, year: int) -> dict[str, float]:
    """Direct per-athlete season stats from ESPN's core API.

    The older site-API summary endpoint 404s for most non-QB athletes, which is
    why league-wide NFL stats used to come back empty for every position except
    quarterback. The core API resolves cleanly across all positions.
    """
    keys = get_league_keys(sport)
    try:
        data = _get_json(
            f"{ESPN_CORE_BASE}/{keys['sport']}/leagues/{keys['league']}"
            f"/seasons/{year}/types/2/athletes/{athlete_id}/statistics",
        )
    except Exception:
        return {}
    cats = (data.get("splits") or {}).get("categories") or []
    flat: dict[str, float] = {}
    for cat in cats:
        for stat in cat.get("stats", []):
            name = stat.get("name")
            value = stat.get("value")
            if name and isinstance(value, (int, float)):
                if name == "interceptions" and cat.get("name") == "passing":
                    name = "passesIntercepted"
                flat[name] = float(value)
    return flat


def fetch_espn_athlete_stats(sport: str, ids: list[int]) -> dict[int, dict]:
    """Season stat lines for specific athletes. Returns {athlete_id: {id, name, line: [{label, value}]}}."""
    sport_key = sport.upper()
    want = {int(i) for i in ids}
    if not want:
        return {}
    try:
        athletes, names_by_cat, season = _fetch_byathlete_pages(sport_key, max_pages=5)
    except Exception:
        athletes, names_by_cat, season = [], {}, None

    spec = _NBA_STAT_LINE if sport_key == "NBA" else None
    out: dict[int, dict] = {}
    found: set[int] = set()

    for item in athletes:
        athlete = item.get("athlete", {})
        aid = athlete.get("id")
        if not aid or int(aid) not in want:
            continue
        flat = _flatten_athlete_stats(item, names_by_cat)
        if sport_key == "NFL":
            position = str((athlete.get("position") or {}).get("abbreviation") or "").upper()
            if position == "QB":
                stat_spec = _NFL_STAT_LINE_QB
            elif position in ("RB", "FB"):
                stat_spec = _NFL_STAT_LINE_RB
            elif position in ("WR", "TE"):
                stat_spec = _NFL_STAT_LINE_WR_TE
            elif position in ("DE", "DT", "NT", "EDGE", "LB", "MLB", "OLB", "ILB"):
                stat_spec = _NFL_STAT_LINE_DL_LB
            elif position in ("CB", "S", "FS", "SS", "DB"):
                stat_spec = _NFL_STAT_LINE_DB
            else:
                stat_spec = _NFL_STAT_LINE_GENERIC
        else:
            stat_spec = spec
        line = []
        for name, label in stat_spec:
            value = flat.get(name)
            if value is not None:
                line.append({"label": label, "value": round(value, 1) if isinstance(value, float) else value})
        if not line:
            line = _fallback_line(flat)
        aid_int = int(aid)
        found.add(aid_int)
        out[aid_int] = {
            "id": aid_int, "season": season,
            "name": athlete.get("displayName"),
            "team": athlete.get("teamShortName") or ((athlete.get("teams") or [{}])[0].get("abbreviation")),
            "line": line[:5],
        }

    # Fallback: directly fetch stats for any player the leaderboard scan missed.
    # For NFL that is every non-QB (the leaderboard is passing-only), so these
    # are fetched in parallel — a serial loop would make an all-positions stats
    # view crawl.
    missing = list(want - found)
    if missing:
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = pool.map(lambda aid: (aid, _fetch_athlete_stats_direct(sport_key, aid)), missing)
        for athlete_id, (season, flat) in results:
            if not flat:
                continue
            if sport_key == "NBA":
                line = []
                for name, label in _NBA_STAT_LINE:
                    value = flat.get(name)
                    if value is not None:
                        line.append({"label": label, "value": round(value, 1) if isinstance(value, float) else value})
                if not line:
                    line = _fallback_line(flat)
            else:
                line = _nfl_line_from_flat(flat)
            if line:
                out[athlete_id] = {"id": athlete_id, "name": None, "team": None, "season": season, "line": line[:5]}

    return out


def fetch_espn_team_stars(sport: str, team_id: str | int, limit: int | None = 10) -> list[dict]:
    """Offer familiar names and a position mix from one current roster request."""
    roster = fetch_espn_team_roster(sport, team_id, limit=None)
    positions: dict[str, int] = {}
    for index, player in enumerate(roster):
        player["_score"] = _fallback_roster_score(sport, player, positions, index)
    abbr = roster[0].get("team") if roster else None
    featured = _presentation_players(sport, abbr or "", roster, limit or 10)
    if limit is not None:
        return featured
    # Include backups, specialists, linemen and inactive players, too.
    seen = {p["id"] for p in featured}
    for player in roster:
        if player["id"] not in seen:
            player.pop("_score", None)
            featured.append(player)
            seen.add(player["id"])
    return featured


def fetch_espn_team_roster(sport: str, team_id: str | int, limit: int | None = 60) -> list[dict]:
    """Real ESPN roster for a single team so the demo can offer player follows
    grouped by the teams a fan picked."""
    keys = get_league_keys(sport)
    sport_key = sport.upper()
    data = _get_json(f"{ESPN_SITE_BASE}/{keys['sport']}/{keys['league']}/teams/{team_id}/roster")
    if not isinstance(data.get("athletes"), list):
        raise ValueError("Missing ESPN roster")

    team_block = data.get("team") or {}
    team_abbr = team_block.get("abbreviation")
    team_name = team_block.get("displayName") or team_block.get("name")

    # NBA returns a flat athletes list; NFL groups athletes by position bucket.
    raw_groups = data.get("athletes") or []
    athletes_raw: list[dict] = []
    for group in raw_groups:
        if isinstance(group, dict) and "items" in group:
            athletes_raw.extend(group.get("items") or [])
        else:
            athletes_raw.append(group)

    players = []
    for athlete in athletes_raw:
        if not athlete.get("id"):
            continue
        position = (athlete.get("position") or {})
        players.append({
            "id": int(athlete.get("id")),
            "name": athlete.get("displayName") or athlete.get("fullName") or "Unnamed player",
            "position": position.get("abbreviation") or position.get("name"),
            "jersey": athlete.get("jersey"),
            "team": team_abbr,
            "team_name": team_name,
            "status": (athlete.get("status") or {}).get("name"),
            "sport": sport_key,
            "headshot": (athlete.get("headshot") or {}).get("href"),
        })
        if limit is not None and len(players) >= limit:
            break

    return players


def fetch_espn_news(sport: str | None = None, limit: int = 12) -> list[dict]:
    """Tailored headline feed straight from ESPN's public news endpoint."""
    sports = [sport.upper()] if sport else ["NBA", "NFL"]
    articles = []
    for sport_key in sports:
        keys = get_league_keys(sport_key)
        try:
            data = _get_json(
                f"{ESPN_SITE_BASE}/{keys['sport']}/{keys['league']}/news",
                {"limit": limit},
            )
        except Exception:
            continue
        for item in data.get("articles", []):
            images = item.get("images") or []
            web_links = (item.get("links") or {}).get("web") or {}
            articles.append({
                "id": str(item.get("id") or item.get("guid") or len(articles) + 1),
                "headline": item.get("headline") or item.get("title") or "",
                "description": item.get("description") or "",
                "published": item.get("published"),
                "sport": sport_key,
                "image": (images[0].get("url") if images else None),
                "link": web_links.get("href"),
                "type": item.get("type") or "story",
            })
    articles.sort(key=lambda a: a.get("published") or "", reverse=True)
    return articles[:limit if sport else limit * 2]


# ESPN's by-athlete leaderboard is single-category. The default (and the
# "offense" category) is the passing leaderboard, so *every* NFL result is a QB.
# Pulling and merging these categories surfaces every position group:
#   offense → QB · scoring → RB/WR/TE · defense → DE/DT/LB/CB/S
_NFL_LEADERBOARD_CATEGORIES = ("offense", "scoring", "defense")
_NFL_POSITION_WEIGHT = {
    "QB": 34.0, "RB": 26.0, "WR": 24.0, "TE": 18.0,
    "DE": 16.0, "EDGE": 16.0, "DT": 14.0, "NT": 13.0,
    "LB": 15.0, "MLB": 15.0, "OLB": 15.0, "ILB": 15.0,
    "CB": 13.0, "S": 12.0, "FS": 12.0, "SS": 12.0, "DB": 12.0,
    "K": 6.0, "P": 4.0,
}


def _athlete_leaderboard_value(item: dict) -> float:
    """Headline numeric value for an athlete on a by-athlete leaderboard."""
    values = [
        v
        for category in item.get("categories", [])
        for v in category.get("values", [])
        if isinstance(v, (int, float))
    ]
    if not values:
        return 0.0
    return sum(values[:6]) / max(1, min(len(values), 6))


def _athlete_card(item: dict, sport_key: str, impact: float) -> dict | None:
    athlete = item.get("athlete", {})
    raw_id = athlete.get("id")
    if not raw_id:
        return None
    return {
        "id": int(raw_id),
        "name": athlete.get("displayName"),
        "position": (athlete.get("position") or {}).get("abbreviation"),
        "team": athlete.get("teamShortName") or ((athlete.get("teams") or [{}])[0].get("abbreviation")),
        "sport": sport_key,
        "impact_score": round(impact, 1),
        "headshot": (athlete.get("headshot") or {}).get("href"),
    }


def _fetch_nfl_athletes_all_positions(limit: int) -> list[dict]:
    """Position-diverse NFL athlete pool merged from several stat leaderboards."""
    keys = get_league_keys("NFL")
    base_url = f"{ESPN_WEB_BASE}/{keys['sport']}/{keys['league']}/statistics/byathlete"
    athletes: list[dict] = []
    seen: set[int] = set()
    for category in _NFL_LEADERBOARD_CATEGORIES:
        try:
            data = _get_json(base_url, {"limit": 50, "category": category})
        except Exception:
            continue
        items = data.get("athletes", [])
        # Normalise each leaderboard to 0..100 so positions ranked by different
        # stats (tackles vs touchdowns vs passing yards) compare fairly; a
        # position weight then keeps the cross-position ordering fan-sensible.
        raw = [_athlete_leaderboard_value(it) for it in items]
        top = max(raw) if raw else 0.0
        for item, value in zip(items, raw):
            card = _athlete_card(item, "NFL", 0.0)
            if not card or card["id"] in seen:
                continue
            seen.add(card["id"])
            norm = (value / top * 100.0) if top else 0.0
            weight = _NFL_POSITION_WEIGHT.get(str(card["position"] or "").upper(), 8.0)
            card["impact_score"] = round(norm + weight, 1)
            athletes.append(card)
    athletes.sort(key=lambda p: p.get("impact_score") or 0, reverse=True)
    return athletes[:limit] if limit else athletes


def fetch_espn_athletes(sport: str, limit: int = 80) -> list[dict]:
    sport_key = sport.upper()
    if sport_key == "NFL":
        nfl = _fetch_nfl_athletes_all_positions(limit)
        if nfl:
            return nfl
        # Fall through to the single-leaderboard path if the category fetch fails.
    keys = get_league_keys(sport)
    try:
        data = _get_json(
            f"{ESPN_WEB_BASE}/{keys['sport']}/{keys['league']}/statistics/byathlete",
            {"limit": limit},
        )
    except Exception:
        return []
    athletes = []
    for index, item in enumerate(data.get("athletes", [])):
        value = _athlete_leaderboard_value(item)
        impact = round(value, 1) if value else round(80 - index * 0.5, 1)
        card = _athlete_card(item, sport_key, impact)
        if card:
            athletes.append(card)
    return athletes


def fetch_standings(sport: str) -> list[dict]:
    """Use ESPN's league records, independent of the feed's date and result limits."""
    keys = get_league_keys(sport)
    data = _get_json(f"https://site.api.espn.com/apis/v2/sports/{keys['sport']}/{keys['league']}/standings")
    season = (data.get("season") or {}).get("displayName")
    rows = []
    for conference in data["children"]:
        for entry in conference["standings"]["entries"]:
            team = entry["team"]
            stats = {stat["name"]: stat.get("value") for stat in entry["stats"]}
            wins = _score_value(stats.get("wins"))
            losses = _score_value(stats.get("losses"))
            ties = _score_value(stats.get("ties")) if sport == "NFL" else None
            pct = stats.get("winPercent")
            if wins is None or losses is None:
                continue
            rows.append({
                "team_id": int(team["id"]), "name": team["displayName"],
                "abbreviation": team["abbreviation"], "season": season,
                "conference": conference.get("name"), "division": "",
                "wins": wins, "losses": losses, "ties": ties,
                "win_pct": round(pct, 3) if (wins or losses or ties) and isinstance(pct, (float, int)) else None,
            })
    return sorted(rows, key=lambda row: (row["win_pct"] is None, -(row["win_pct"] or 0), row["name"]))


# Key by ESPN's stat name, never a column offset. Passing and defensive
# interceptions share a key, so disambiguate those at the category boundary.
_BOX_STATS = {
    "passingYards": "Passing yards", "passingTouchdowns": "Passing TDs",
    "rushingYards": "Rushing yards", "rushingAttempts": "Carries",
    "rushingTouchdowns": "Rushing TDs", "receivingYards": "Receiving yards",
    "receptions": "Receptions", "receivingTargets": "Targets", "receivingTouchdowns": "Receiving TDs",
    "totalTackles": "Tackles", "sacks": "Sacks", "totalKickingPoints": "Kicking points",
    "points": "Points", "assists": "Assists", "rebounds": "Rebounds",
    "steals": "Steals", "blocks": "Blocks", "turnovers": "Turnovers",
}


def extract_box_scores(summary: dict) -> list[dict]:
    """Keep reported zeros and signed yardage. Omit blanks, DNPs and non-numbers."""
    import math

    players = {}
    for block in (summary.get("boxscore") or {}).get("players") or []:
        team = (block.get("team") or {}).get("abbreviation")
        if not team:
            continue
        for group in block.get("statistics") or []:
            for row in group.get("athletes") or []:
                athlete = row.get("athlete") or {}
                aid = str(athlete.get("id") or "")
                if not aid.isdigit() or not athlete.get("displayName") or row.get("didNotPlay"):
                    continue
                stats = {}
                for key, raw in zip(group.get("keys") or [], row.get("stats") or []):
                    label = _BOX_STATS.get(key)
                    if key == "interceptions":
                        label = "INTs thrown" if group.get("name") == "passing" else "Interceptions"
                    if not label:
                        continue
                    try:
                        value = float(raw)
                    except (ValueError, TypeError):
                        continue
                    if math.isfinite(value):
                        stats[label] = value
                if stats:
                    player = players.setdefault((team, aid), {
                        "id": int(aid), "name": athlete["displayName"], "team": team, "stats": {},
                        "headshot": (athlete.get("headshot") or {}).get("href"),
                    })
                    player["stats"].update(stats)
    return list(players.values())
