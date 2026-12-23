"""
Personalized feed and fan-perspective recap endpoints.
"""
from fastapi import APIRouter, HTTPException, Query

from api.espn_public import (
    extract_summary_leaders,
    extract_summary_plays,
    load_scoreboards, recent_games,
    fetch_espn_game_by_id,
    fetch_espn_summary_by_id,
)
from api.recaps import _lead_changes, _memo_get, _memo_set, _period_label, _period_scores, llm_text
from cache.redis_client import cache_get, cache_set

router = APIRouter(prefix="/api", tags=["feed"])


def _parse_favorite_keys(raw: str | None) -> set[tuple[str, str]]:
    keys = set()
    for item in (raw or "").split(","):
        if ":" not in item:
            continue
        sport, abbreviation = item.split(":", 1)
        if sport and abbreviation:
            keys.add((sport.upper(), abbreviation.upper()))
    return keys


def _game_team_keys(game: dict) -> set[tuple[str, str]]:
    sport = game.get("sport", "").upper()
    return {
        (sport, ((game.get("home_team") or {}).get("abbreviation") or "").upper()),
        (sport, ((game.get("away_team") or {}).get("abbreviation") or "").upper()),
    }


@router.get("/feed")
def get_personalized_feed(
    limit: int = Query(20, ge=1, le=500),
    favorite_teams: str | None = Query(None),
    sport: str | None = Query(None, pattern="^(NFL|NBA)$"),
):
    favorite_keys = _parse_favorite_keys(favorite_teams)
    sports = [sport] if sport else [s for s in ("NBA", "NFL") if not favorite_keys or any(k[0] == s for k in favorite_keys)]
    rows, failures = [], []
    for league in sports:
        batch = load_scoreboards(league)
        failures.extend(f"{league}:{key}" for key in batch.failed)
        keys = {k for k in favorite_keys if k[0] == league}
        rows.extend(g for g in batch.games
                    if g.get("season_type") != 1 and (not keys or keys & _game_team_keys(g)))
    if failures and not rows:
        raise HTTPException(503, "ESPN scoreboards unavailable for this selection")
    return {
        "games": recent_games(rows, limit),
        "source": "ESPN",
        "partial": bool(failures),
        "unavailable": failures,
        "truncated": len(rows) > limit,
        "favorite_team_ids": [],
        "favorite_team_keys": [f"{sport}:{abbr}" for sport, abbr in sorted(favorite_keys)],
        "onboarded": bool(favorite_keys),
    }


def _fan_recap_key(game_id: int, team: str | None) -> str:
    return f"fan_recap:v2:{game_id}:{(team or '').upper()}"


@router.get("/games/{game_id}/fan-recap")
def get_fan_recap(game_id: int, team: str | None = Query(None)):
    key = _fan_recap_key(game_id, team)
    cached = _memo_get(key) or cache_get(key)
    if cached:
        return cached
    return {"game_id": game_id, "content": None, "status": "not_generated"}


@router.post("/games/{game_id}/fan-recap/generate")
async def generate_fan_recap(game_id: int, team: str | None = Query(None)):
    resolved_game = fetch_espn_game_by_id(game_id)
    resolved_summary = fetch_espn_summary_by_id(game_id)
    if not resolved_game or not resolved_summary:
        raise HTTPException(status_code=404, detail="Game not found")
    sport, game = resolved_game
    _, summary = resolved_summary

    away, home = game["away_team"], game["home_team"]
    fan_team = home if (team or "").upper() == (home.get("abbreviation") or "").upper() else away
    other_team = home if fan_team is away else away
    fan_score = game["home_score"] if fan_team is home else game["away_score"]
    other_score = game["home_score"] if other_team is home else game["away_score"]

    leaders = extract_summary_leaders(summary)
    all_plays = extract_summary_plays(summary, sport, limit=300)
    plays = [p for p in all_plays if p.get("play_type") != "other"][-16:]
    leader_lines = "\n".join(f"{r['team']} — {r['player']}: {r['stat_line']} ({r['category']})" for r in leaders)
    play_lines = "\n".join(
        f"P{p.get('period')} {p.get('clock') or ''}: {p.get('description')}" for p in plays
    )

    won = fan_score is not None and other_score is not None and fan_score > other_score
    tone = (
        "Your team WON — write with energy and celebration, but stay specific about how they did it."
        if won else
        "Your team LOST — write an honest, clear-eyed post-mortem. No sugarcoating, no despair; what went wrong and what's fixable."
    )

    content = llm_text(
        system=(
            f"You write game recaps for die-hard {fan_team.get('name')} fans, from their perspective "
            "('we', 'our'). Ground everything strictly in the provided data — never invent stats or plays. "
            "Output Markdown, 600-900 words, with detailed emotional and tactical analysis."
        ),
        prompt=(
            f"{tone}\n\nGame: {away.get('name')} {game.get('away_score')} at "
            f"{home.get('name')} {game.get('home_score')} ({(game.get('game_date') or '')[:10]})\n\n"
            f"Statistical leaders:\n{leader_lines or 'not available'}\n\n"
            f"Late notable plays:\n{play_lines or 'not available'}"
        ),
        max_tokens=1700,
    )
    generated_by = "llm" if content else "data"

    if not content:
        verdict = "took this one" if won else "came up short"
        leader_rows = "\n".join(
            f"- **{r['player']}** ({r['team']}) — {r['stat_line']} {r['category'].lower()}" for r in leaders
        ) or "- Leaders not published yet."
        play_rows = "\n".join(
            f"- **{_period_label(sport, p.get('period') or 1)} {p.get('clock') or ''}** — "
            f"{p.get('description')} ({away.get('abbreviation')} {p.get('away_score')}-"
            f"{p.get('home_score')} {home.get('abbreviation')})."
            for p in plays[-10:]
        ) or "- Play-by-play details are still filling in."
        periods = _period_scores(all_plays, sport)
        period_rows = "\n".join(
            f"| {row['label']} | {row['away']} | {row['home']} |" for row in periods
        )
        period_table = (
            f"| Period | {away.get('abbreviation')} | {home.get('abbreviation')} |\n"
            f"|---|---:|---:|\n{period_rows}"
            if period_rows else "Period scoring is still filling in."
        )
        lead_changes = _lead_changes(all_plays)
        emotional_read = (
            "The best part: the scoreboard pressure eventually matched the box-score production."
            if won else
            "The frustrating part: the decisive possessions arrived in a tight cluster, and there was not enough response after that."
        )
        content = (
            f"# {fan_team.get('name')} {verdict}, "
            f"{fan_score if fan_score is not None else '—'}-{other_score if other_score is not None else '—'}\n\n"
            f"## How It Went\nAgainst {other_team.get('name')} on {(game.get('game_date') or '')[:10]}, "
            f"the scoreboard ended {away.get('name')} {game.get('away_score')}, {home.get('name')} {game.get('home_score')}. "
            f"There were {lead_changes} lead change{'s' if lead_changes != 1 else ''}, so the story was not just the final margin; "
            f"it was which side handled the pressure possessions better. {emotional_read}\n\n"
            f"## Score Flow\n{period_table}\n\n"
            f"## Turning Points\n{play_rows}\n\n"
            f"## Who Showed Up\n{leader_rows}"
        )

    result = {
        "game_id": game_id,
        "content": content,
        "status": "ready",
        "team": fan_team.get("abbreviation"),
        "generated_by": generated_by,
    }
    key = _fan_recap_key(game_id, team)
    # In-process memo always (the frontend polls the GET right after generating);
    # durable cache only for LLM output so a transient provider error can't pin
    # the fallback version.
    _memo_set(key, result)
    if generated_by == "llm":
        cache_set(key, result)
    return result
