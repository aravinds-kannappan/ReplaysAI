from typing import Optional

import httpx
from fastapi import APIRouter, HTTPException, Query

from cache.redis_client import cache_get, cache_set
from api.espn_public import (
    _get_json, fetch_standings, fetch_espn_teams, fetch_espn_team_stars, fetch_espn_athlete_stats,
)

router = APIRouter(prefix="/api", tags=["rankings"])

STANDINGS_TTL = 300


@router.get("/rankings")
def get_rankings(sport: Optional[str] = Query(None)):
    sports = [sport.upper()] if sport else ["NBA", "NFL"]
    result = {}
    for sport_key in sports:
        cache_key = f"rankings:records:v2:{sport_key}"
        cached = cache_get(cache_key)
        if cached:
            result[sport_key] = cached
            continue

        try:
            standings = fetch_standings(sport_key)
        except (httpx.HTTPError, ValueError, TypeError, KeyError, AttributeError) as exc:
            raise HTTPException(503, "ESPN standings unavailable") from exc
        if standings:
            cache_set(cache_key, standings, ttl=STANDINGS_TTL)
        result[sport_key] = standings
    return result


@router.get("/teams")
def get_teams(sport: Optional[str] = Query(None)):
    sports = [sport.upper()] if sport else ["NBA", "NFL"]
    teams = []
    for sport_key in sports:
        teams.extend(fetch_espn_teams(sport_key))
    if not teams:
        raise HTTPException(503, "Team directory unavailable")
    return teams


@router.get("/teams/{team_id}/players")
def get_team_players(team_id: int, sport: str = Query(...), full: bool = False):
    """One ESPN roster read. Full mode keeps suggestions first and includes every position."""
    try:
        return fetch_espn_team_stars(sport.upper(), team_id, limit=None if full else 10)
    except (httpx.HTTPError, ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(503, "ESPN roster unavailable") from exc


@router.get("/players/search")
def search_players(sport: str = Query(..., pattern="^(NFL|NBA)$"), q: str = Query(..., min_length=2, max_length=64)):
    """League-scoped ESPN suggestions without crawling all team rosters."""
    try:
        data = _get_json("https://site.web.api.espn.com/apis/search/v2",
                         {"query": q, "type": "player", "limit": 40})
        results = {}
        for group in data["results"]:
            for row in group.get("contents", []):
                aid = str(row.get("uid", "")).split("~a:")[-1]
                if not aid.isdigit() or row.get("defaultLeagueSlug") != sport.lower():
                    continue
                results[aid] = {"id": int(aid), "name": row.get("displayName"),
                                "team": row.get("subtitle"), "headshot": (row.get("image") or {}).get("default")}
        return list(results.values())[:10]
    except (httpx.HTTPError, KeyError, AttributeError, TypeError, ValueError) as exc:
        raise HTTPException(503, "Player search unavailable") from exc


@router.get("/team-reel")
def get_team_reel(team: str = Query(...), max_games: int = 4):
    """Real-video reel compiled from a team's previous finished games."""
    from api.reels import build_team_season_reel

    return build_team_season_reel(team, max_games=max_games)


@router.get("/players/stats")
def get_player_stats(sport: str = Query(...), ids: str = Query("")):
    """Season stat lines for the given athlete ids, compiled from previous games."""
    id_list = [int(x) for x in ids.split(",") if x.strip().isdigit()]
    if not id_list:
        return {}
    return fetch_espn_athlete_stats(sport.upper(), id_list)


@router.get("/players/{player_id}")
def get_player(player_id: int, sport: str = Query("NBA", pattern="^(NBA|NFL)$"), season: int | None = None):
    from api.player_log import player_log

    return player_log(sport, player_id, season)
