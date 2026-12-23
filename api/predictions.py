"""
Prediction (pick'em) endpoints.

Picks are stored per anonymous device in the Redis store (db/store.py) and
scored for real: when a picked game finishes, the pick resolves on the next read
and points flow to the leaderboard. When no REDIS_URL is configured the store
reports that persistence is unavailable so the client can offer device-only picks.
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from api.espn_public import fetch_espn_game_by_id, load_scoreboards
from middleware.identity import AuthUser, get_current_user, get_optional_user
from db import store

router = APIRouter(prefix="/api/predictions", tags=["predictions"])


def _winner_team_id(game: dict) -> Optional[int]:
    """Only a confirmed, scored final can settle a pick."""
    if game.get("status") != "final":
        return None
    hs, as_ = game.get("home_score"), game.get("away_score")
    if hs is None or as_ is None or hs == as_:
        return None
    return game["home_team"]["id"] if hs > as_ else game["away_team"]["id"]


def _resolve_finished(device_id: str, picks: dict[int, dict]) -> None:
    """Score any picks whose game has finished, oldest first so streaks count
    in chronological order."""
    pending = [p for p in picks.values() if not p.get("resolved")]
    for pick in sorted(pending, key=lambda x: x.get("game_date") or ""):
        resolved = fetch_espn_game_by_id(pick["game_id"])
        if not resolved:
            continue
        winner = _winner_team_id(resolved[1])
        if winner is None:
            continue
        store.mark_resolved(device_id, pick["game_id"], pick["predicted_winner_team_id"] == winner)


@router.get("")
def list_predictions(_status: Optional[str] = None, user: AuthUser = Depends(get_current_user)):
    picks = store.get_pick_map(user.id)
    if picks:
        _resolve_finished(user.id, picks)
        picks = store.get_pick_map(user.id)
    return [
        {
            "id": p["game_id"],
            "game_id": p["game_id"],
            "predicted_winner_team_id": p["predicted_winner_team_id"],
            "is_correct": p.get("is_correct"),
            "resolved_at": p.get("resolved_at"),
            "points_earned": p.get("points_earned", 0),
        }
        for p in picks.values()
    ]


@router.get("/upcoming")
def upcoming_games(
    user: Optional[AuthUser] = Depends(get_optional_user),
    sport: str | None = Query(None, pattern="^(NBA|NFL)$"),
):
    picked = set(store.get_pick_map(user.id).keys()) if user else set()
    rows = []
    for league in ([sport] if sport else ("NBA", "NFL")):
        batch = load_scoreboards(league)
        if batch.failed and not batch.games:
            raise HTTPException(503, "ESPN schedule unavailable")
        for game in batch.games:
            if game["status"] != "scheduled":
                continue
            rows.append({
                "id": game["id"],
                "external_id": game.get("external_id"),
                "sport": game["sport"],
                "game_date": game.get("game_date"),
                "home_team": game["home_team"],
                "away_team": game["away_team"],
                "already_predicted": game["id"] in picked,
            })
    return sorted(rows, key=lambda row: row.get("game_date") or "")[:40]


class PredictionBody(BaseModel):
    game_id: int
    predicted_winner_team_id: int
    predicted_score_diff: Optional[int] = None


@router.post("")
def create_prediction(body: PredictionBody, user: AuthUser = Depends(get_current_user)):
    resolved = fetch_espn_game_by_id(body.game_id)
    game = resolved[1] if resolved else None
    sport = resolved[0] if resolved else None
    if not game:
        raise HTTPException(503, "Could not verify the game")
    if game.get("status") != "scheduled":
        raise HTTPException(409, "Picks are closed")
    if body.predicted_winner_team_id not in (game["home_team"]["id"], game["away_team"]["id"]):
        raise HTTPException(422, "Team is not in this game")
    game_date = game.get("game_date")
    pick = None if user.is_guest else store.save_pick(
        user.id, body.game_id, body.predicted_winner_team_id, sport, game_date)
    if pick is None:
        raise HTTPException(503, "pick_storage_unavailable")
    if pick.get("resolved"):
        raise HTTPException(409, "Pick already resolved")
    return {
        "id": body.game_id,
        "game_id": body.game_id,
        "predicted_winner_team_id": body.predicted_winner_team_id,
        "predicted_score_diff": body.predicted_score_diff,
        "is_correct": pick.get("is_correct"),
        "points_earned": pick.get("points_earned", 0),
        "game": game,
        "storage": "store",
    }
