import { useState } from "react";
import ReactMarkdown from "react-markdown";
import { useParams, Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../lib/auth";
import axios from "axios";
import { apiPath } from "../lib/api";
import type { BoxPlayer } from "../lib/form";
import { useGame } from "../hooks/useGames";
import { useCurrentUser } from "../hooks/useUser";
import { useCreatePrediction, usePredictions } from "../hooks/usePredictions";
import RecapViewer from "../components/RecapViewer";
import HighlightReel from "../components/HighlightReel";
import PlayTimeline from "../components/PlayTimeline";

type Tab = "recap" | "fan" | "reels" | "plays";

async function authFetch(getToken: () => Promise<string | null>, url: string, options: Record<string, unknown> = {}) {
  const token = await getToken();
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await axios({ url: apiPath(url), headers, ...options });
  return res.data;
}

export default function GameDetail() {
  const { id } = useParams<{ id: string }>();
  const gameId = Number(id);
  const { data: game, isLoading, isError, refetch } = useGame(gameId);
  const box = useQuery<BoxPlayer[]>({
    queryKey: ["box", game?.sport, gameId],
    enabled: game?.status === "final",
    queryFn: async () => (await axios.get(apiPath(`/api/games/${gameId}/box-score`), { params: { sport: game?.sport } })).data.players,
    staleTime: 600_000,
  });
  const { data: user } = useCurrentUser();
  const { getToken } = useAuth();
  const [tab, setTab] = useState<Tab>("recap");
  const [fanGenerating, setFanGenerating] = useState(false);
  const qc = useQueryClient();
  const createPrediction = useCreatePrediction();
  const predictions = usePredictions();
  const pick = predictions.data?.find((p) => p.game_id === gameId) ??
    (createPrediction.data?.game_id === gameId ? createPrediction.data : undefined);
  const picked = pick?.predicted_winner_team_id;

  // Which of the user's favorite teams is playing in this game — the fan recap
  // is written from that team's perspective.
  const favTeams = (user?.favorite_teams ?? []) as { id: number; sport: string; abbreviation: string | null }[];
  const fanTeamAbbr = game
    ? favTeams.find((t) =>
        t.sport === game.sport &&
        (t.abbreviation === game.home_team.abbreviation || t.abbreviation === game.away_team.abbreviation),
      )?.abbreviation ?? null
    : null;

  const { data: fanRecap } = useQuery({
    queryKey: ["fan-recap", gameId, fanTeamAbbr],
    queryFn: () =>
      authFetch(getToken, `/api/games/${gameId}/fan-recap`, { params: fanTeamAbbr ? { team: fanTeamAbbr } : {} }),
    enabled: tab === "fan",
  });

  async function generateFanRecap() {
    setFanGenerating(true);
    try {
      await authFetch(getToken, `/api/games/${gameId}/fan-recap/generate`, {
        method: "post",
        params: fanTeamAbbr ? { team: fanTeamAbbr } : {},
      });
      let attempts = 0;
      const poll = setInterval(async () => {
        attempts++;
        await qc.invalidateQueries({ queryKey: ["fan-recap", gameId, fanTeamAbbr] });
        const data = qc.getQueryData<{ content: string | null }>(["fan-recap", gameId, fanTeamAbbr]);
        if (data?.content || attempts > 24) {
          clearInterval(poll);
          setFanGenerating(false);
        }
      }, 5000);
    } catch {
      setFanGenerating(false);
    }
  }

  function handlePick(winnerId: number) {
    if (!game || game.status === "final") return;
    createPrediction.mutate({ game_id: gameId, predicted_winner_team_id: winnerId });
  }

  if (isLoading) return <div className="page-center">Loading game…</div>;
  if (!game) return <div className="page-center" role="alert">Game unavailable. <button className="btn-ghost" onClick={() => refetch()}>Retry</button> <Link to="/season">Browse games</Link></div>;

  const dateLabel = game.game_date
    ? new Date(game.game_date).toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric", year: "numeric" })
    : "";

  const userHasTeamInGame = !!fanTeamAbbr && game.status === "final" &&
    game.home_score != null && game.away_score != null && game.home_score !== game.away_score;

  return (
    <div className={`page-game-detail league-${game.sport.toLowerCase()}`}>
      {isError && <p role="alert">Refresh failed. Showing the last successful score.</p>}
      <Link to="/feed" className="back-link">← Back to feed</Link> · <Link className="back-link" to="/season">Game archive</Link>

      <div className="game-header">
        <div className="game-sport-date">
          <span className="sport-tag">{game.sport}</span>
          <span className="game-date">{dateLabel}</span>
          <span className={`badge badge-${game.status}`}>{game.status.toUpperCase()}</span>
        </div>

        <div className="scoreboard">
          <div className="scoreboard-team">
            <span className="sb-abbr">{game.away_team.abbreviation}</span>
            <span className="sb-name">{game.away_team.name}</span>
            <span className={`sb-score ${game.status === "final" && game.away_score != null && game.home_score != null && game.away_score > game.home_score ? "score-winner" : ""}`}>
              {game.status === "scheduled" ? "—" : game.away_score ?? "—"}
            </span>
          </div>
          <div className="scoreboard-divider">@</div>
          <div className="scoreboard-team">
            <span className="sb-abbr">{game.home_team.abbreviation}</span>
            <span className="sb-name">{game.home_team.name}</span>
            <span className={`sb-score ${game.status === "final" && game.home_score != null && game.away_score != null && game.home_score > game.away_score ? "score-winner" : ""}`}>
              {game.status === "scheduled" ? "—" : game.home_score ?? "—"}
            </span>
          </div>
        </div>

        {/* Quick prediction for upcoming games */}
        {game.status === "scheduled" && (
          <div className="game-prediction">
            <p className="pred-prompt">Who wins? Device-only picks earn no points.</p>
            <div className="pred-btns">
              <button
                className={`pred-btn ${picked === game.away_team.id ? "selected" : ""}`}
                onClick={() => handlePick(game.away_team.id!)}
                disabled={!!picked || createPrediction.isPending || predictions.isLoading}
              >
                {game.away_team.abbreviation}
              </button>
              <button
                className={`pred-btn ${picked === game.home_team.id ? "selected" : ""}`}
                onClick={() => handlePick(game.home_team.id!)}
                disabled={!!picked || createPrediction.isPending || predictions.isLoading}
              >
                {game.home_team.abbreviation}
              </button>
            </div>
            {createPrediction.isError && <p role="alert">Could not confirm this pick. Please retry.</p>}
            {picked && <p className="pred-submitted">{pick?.storage === "device" ? "Saved on this device only · No points" : "Pick saved · Scored after the final"}</p>}
          </div>
        )}
      </div>

      {game.status === "final" && <details className="game-box" open>
        <summary>Player analysis · ESPN box score</summary>
        {box.isLoading && <p role="status">Loading players…</p>}
        {box.isError && <p role="alert">Box score unavailable. <button className="btn-ghost" onClick={() => box.refetch()}>Retry</button></p>}
        {box.data && !box.data.length && <p>No player lines published.</p>}
        <div className="game-box-list">{box.data?.map((p) => (
          <Link key={p.id} to={`/player/${p.id}?sport=${game.sport}&season=${game.season_year ?? ""}&event=${game.id}`}>
            <strong>{p.name} ↗</strong> · {p.team}
            <span>{Object.entries(p.stats).slice(0, 3).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(" · ")}</span>
          </Link>
        ))}</div>
      </details>}
      <div className="tab-bar">
        {(["recap", ...(userHasTeamInGame ? ["fan"] : []), "reels", "plays"] as Tab[]).map((t) => (
          <button key={t} aria-pressed={tab === t} className={`tab-btn ${tab === t ? "active" : ""}`} onClick={() => setTab(t)}>
            {t === "fan" ? "My Team" : t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      <div className="tab-content">
        {tab === "recap" && <RecapViewer gameId={gameId} gameStatus={game.status} />}
        {tab === "fan" && (
          <div className="fan-recap">
            {fanRecap?.content ? (
              <div className="recap-content fan-recap-content">
                <div className="fan-badge">Your Team's Perspective</div>
                <ReactMarkdown>{fanRecap.content}</ReactMarkdown>
              </div>
            ) : (
              <div className="recap-placeholder">
                <p>Get a recap written just for your team's fans.</p>
                <button className="btn-generate" onClick={generateFanRecap} disabled={fanGenerating}>
                  {fanGenerating ? "Generating fan recap…" : "Generate My Team's Recap"}
                </button>
              </div>
            )}
          </div>
        )}
        {tab === "reels" && <HighlightReel gameId={gameId} />}
        {tab === "plays" && <PlayTimeline gameId={gameId} />}
      </div>
    </div>
  );
}
