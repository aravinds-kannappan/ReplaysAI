"""ESPN athlete logs, separate from team box scores and prediction settlement."""
import math
from concurrent.futures import ThreadPoolExecutor

import httpx
from fastapi import HTTPException

from api.espn_public import ESPN_WEB_BASE, _get_json, get_league_keys

METRICS = {
    "minutes": "Minutes", "fouls": "Personal fouls",
    "offensiveRebounds": "Offensive rebounds", "defensiveRebounds": "Defensive rebounds",
    "assistTackles": "Assisted tackles", "fumblesForced": "Forced fumbles",
    "fumblesRecovered": "Fumble recoveries", "interceptionYards": "INT return yards",
    "QBRating": "Passer rating", "longPassing": "Longest pass", "longRushing": "Longest rush",
    "longReception": "Longest catch", "longFieldGoalMade": "Longest field goal",
    "points": "Points", "totalRebounds": "Rebounds", "assists": "Assists",
    "blocks": "Blocks", "steals": "Steals", "turnovers": "Turnovers",
    "passingYards": "Passing yards", "passingTouchdowns": "Passing TDs",
    "passingAttempts": "Pass attempts", "completions": "Completions",
    "rushingYards": "Rushing yards", "rushingAttempts": "Carries", "rushingTouchdowns": "Rushing TDs",
    "receivingYards": "Receiving yards", "receivingTargets": "Targets", "receptions": "Receptions",
    "receivingTouchdowns": "Receiving TDs", "totalTackles": "Tackles", "soloTackles": "Solo tackles",
    "passesDefended": "Passes defended", "fieldGoalsMade": "Field goals made",
    "fieldGoalAttempts": "Field goal attempts", "totalKickingPoints": "Kicking points",
    "puntYards": "Punt yards", "punts": "Punts", "fumblesLost": "Fumbles lost",
}


SHOT_PAIRS = {
    "threePointFieldGoalsMade-threePointFieldGoalsAttempted": ("Threes made", "Three-point attempts", "Three-point %"),
    "fieldGoalsMade-fieldGoalsAttempted": ("Field goals made", "Field goal attempts", "Field goal %"),
    "freeThrowsMade-freeThrowsAttempted": ("Free throws made", "Free throw attempts", "Free throw %"),
    "fieldGoalsMade-fieldGoalAttempts": ("Field goals made", "Field goal attempts", "Field goal %"),
    "extraPointsMade-extraPointAttempts": ("Extra points made", "Extra point attempts", "Extra point %"),
}


def log_stats(names, values):
    stats = {}
    for key, raw in zip(names, values):
        if key in SHOT_PAIRS:
            makes, tries, rate = SHOT_PAIRS[key]
            pair = str(raw).split("-")
            if len(pair) == 2 and all(n.isdigit() for n in pair):
                made, attempts = map(int, pair)
                if made <= attempts:
                    stats.update({makes: made, tries: attempts})
                    if attempts:
                        stats[rate] = round(made / attempts * 100, 1)
            continue
        label = METRICS.get(key)
        if key == "interceptions":
            label = "INTs thrown" if "passingYards" in names else "Interceptions"
        if key == "sacks":
            label = "Sacks taken" if "passingYards" in names else "Sacks"
        if not label:
            continue
        try:
            value = float(raw)
        except (ValueError, TypeError):
            continue
        if math.isfinite(value):
            stats[label] = value
    attempts = stats.get("Pass attempts")
    completions = stats.get("Completions")
    if attempts and completions is not None and 0 <= completions <= attempts:
        stats["Completion %"] = round(completions / attempts * 100, 1)
    return stats


def game_log(data: dict) -> dict:
    if set(data) == {"filters"}:
        return {"games": [], "omitted": 0}
    events = data.get("events") or {}
    rows = {}
    missing = 0
    for season in data["seasonTypes"]:
        for group in season.get("categories") or []:
            for line in group.get("events") or []:
                key = str(line.get("eventId") or "")
                event = events.get(key) or {}
                if not key.isdigit() or not event.get("gameDate") or event.get("gameResult") not in ("W", "L", "T"):
                    missing += 1
                    continue
                stats = log_stats(data.get("names") or [], line.get("stats") or [])
                rows[key] = {
                    "id": int(key), "date": event["gameDate"], "phase": season.get("displayName"),
                    "team": (event.get("team") or {}).get("abbreviation"),
                    "opponent": (event.get("opponent") or {}).get("abbreviation"),
                    "stats": stats,
                }
    return {"games": sorted(rows.values(), key=lambda g: g["date"]), "omitted": missing}


def player_log(sport: str, player_id: int, season: int | None):
    keys = get_league_keys(sport)
    base = f"{ESPN_WEB_BASE}/{keys['sport']}/{keys['league']}/athletes/{player_id}"
    errors = (httpx.HTTPError, KeyError, AttributeError, TypeError, ValueError)
    with ThreadPoolExecutor(2) as pool:
        profile = pool.submit(_get_json, base)
        try:
            log = game_log(_get_json(base + "/gamelog", {"season": season} if season else None))
        except errors as exc:
            raise HTTPException(503, "ESPN game log unavailable") from exc
        try:
            athlete = profile.result()["athlete"]
        except errors:
            athlete = {}
    return {**log, "id": player_id, "sport": sport, "name": athlete.get("displayName"),
            "headshot": (athlete.get("headshot") or {}).get("href"),
            "position": (athlete.get("position") or {}).get("abbreviation"), "source": "ESPN"}
