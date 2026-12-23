import { memo } from "react";
import { Link } from "react-router-dom";
import type { Game } from "../types";

interface Props {
  game: Game;
}

function statusBadge(status: string, detail?: string) {
  if (status === "live") return <span className="badge badge-live">LIVE {detail}</span>;
  if (status === "final") return <span className="badge badge-final">FINAL</span>;
  return <span className="badge badge-scheduled">{status === "scheduled" ? "UPCOMING" : status.toUpperCase()}</span>;
}

function ScoreCard({ game }: Props) {
  const dateLabel = game.game_date
    ? new Date(game.game_date).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York", ...(game.status === "scheduled" ? { hour: "numeric", minute: "2-digit", timeZoneName: "short" } as const : {}) })
    : "";

  return (
    <Link to={`/game/${game.id}`} className="score-card">
      <div className="score-card-header">
        <span className="sport-tag">{game.season_type === 3 ? "Playoffs" : game.season_type === 1 ? "Preseason" : game.sport}</span>
        <span className="game-date">{dateLabel}</span>
        {statusBadge(game.status, game.detail)}
      </div>
      <div className="score-card-body">
        <div className="team-row">
          {game.away_team.logo && <img src={game.away_team.logo} loading="lazy" alt="" onError={(e) => e.currentTarget.hidden = true} />}
          <span className="team-abbr">{game.away_team.abbreviation}</span>
          <span className="team-name">{game.away_team.name}</span>
          <span className={`team-score ${game.status === "final" && game.away_score != null && game.home_score != null && game.away_score > game.home_score ? "score-winner" : ""}`}>
            {game.away_score ?? "—"}
          </span>
        </div>
        <div className="team-row">
          {game.home_team.logo && <img src={game.home_team.logo} loading="lazy" alt="" onError={(e) => e.currentTarget.hidden = true} />}
          <span className="team-abbr">{game.home_team.abbreviation}</span>
          <span className="team-name">{game.home_team.name}</span>
          <span className={`team-score ${game.status === "final" && game.home_score != null && game.away_score != null && game.home_score > game.away_score ? "score-winner" : ""}`}>
            {game.home_score ?? "—"}
          </span>
        </div>
      </div>
    </Link>
  );
}

export default memo(ScoreCard);
