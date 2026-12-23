"""ESPN league headlines or a filtered list for followed teams and players."""
from typing import Optional

from fastapi import APIRouter, Query

from api.espn_public import fetch_espn_news

router = APIRouter(prefix="/api", tags=["news"])


@router.get("/news")
def get_news(sport: Optional[str] = Query(None), keywords: str = Query(""), limit: int = 12, league_feed: bool = False):
    kws = [k.strip().lower() for k in keywords.split(",") if k.strip()]
    if league_feed:
        return fetch_espn_news(sport, limit=min(20, limit))
    if not kws:
        # Nothing followed → no personalized news (never general sports news).
        return []
    articles = fetch_espn_news(sport, limit=50)
    matched = [
        a for a in articles
        if any(k in f"{a.get('headline','')} {a.get('description','')}".lower() for k in kws)
    ]
    return matched[:limit]
