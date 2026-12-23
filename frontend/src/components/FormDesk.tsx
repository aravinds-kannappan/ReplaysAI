import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueries } from "@tanstack/react-query";
import axios from "axios";
import { apiPath } from "../lib/api";
import { barScale, comparison, scoringSummary, teamResults, type BoxPlayer } from "../lib/form";
import type { Game } from "../types";
import type { FavoriteTeam, FollowedPlayer } from "../hooks/useUser";
import "./FormDesk.css";

type Result = ReturnType<typeof teamResults>[number];
type Props = {
  sport: string;
  games: Game[];
  teams: FavoriteTeam[];
  followed: FollowedPlayer[];
};

function shortDate(date: string | null) {
  return date ? new Date(date).toLocaleDateString(undefined, { timeZone: "America/New_York", month: "short", day: "numeric" }) : "Undated";
}

function signed(n: number) {
  return (n > 0 ? "+" : "") + n.toFixed(1);
}

function PlayerForm({ sport, team, rows, followed }: {
  sport: string; team: string; rows: Result[]; followed: FollowedPlayer[];
}) {
  const [playerId, setPlayerId] = useState<number>();
  const [metricChoice, setMetric] = useState("");
  const boxes = useQueries({
    queries: rows.map(({ id }) => ({
      queryKey: ["box", sport, id],
      queryFn: async () => (await axios.get<{ players: BoxPlayer[] }>(apiPath(`/api/games/${id}/box-score`), { params: { sport } })).data.players,
      staleTime: 600_000,
      retry: false,
    })),
  });
  const loading = boxes.some((b) => b.isLoading);
  const failed = boxes.filter((b) => b.isError);
  const lines: BoxPlayer[][] = boxes.map((b) => (b.data ?? []).filter((p) => p.team === team));
  const followedIds = new Set(followed.filter((p) => p.sport === sport).map((p) => p.id));
  const players = [...new Map(lines.flat().map((p) => [p.id, p])).values()]
    .sort((a, b) => Number(followedIds.has(b.id)) - Number(followedIds.has(a.id)));
  const player = players.find((p) => p.id === playerId) ?? players[0];
  const stats: Record<string, number>[] = lines.map((game) => game.find((p) => p.id === player?.id)?.stats ?? {});
  const metrics = [...new Set(stats.flatMap(Object.keys))];
  const preferred = ["Passing yards", "Rushing yards", "Receiving yards", "Points", "Tackles"];
  const metric = metrics.includes(metricChoice) ? metricChoice : preferred.find((m) => metrics.includes(m)) ?? metrics[0];
  const values = stats.map((s) => s[metric]);
  const { origin, unit } = barScale(values);
  const delta = comparison(values);
  const available = values.filter(Number.isFinite).length;
  return (
    <section className="desk-players dash-panel" aria-label="Player analysis">
      <div className="desk-eyebrow">ESPN box scores · {team} · Last {rows.length} finals</div>
      <h2>Player spotlight</h2>
      {loading && <p role="status">Loading box scores…</p>}
      {failed.length > 0 && <p role="alert">{failed.length} box score{failed.length > 1 && "s"} unavailable. <button className="btn-ghost" onClick={() => failed.forEach((b) => b.refetch())}>Retry</button></p>}
      {!loading && !players.length && !failed.length && <p>No individual lines published for these games.</p>}
      {player && !loading && <>
        <div className="desk-controls">
          <label>Player<select value={player.id} onChange={(e) => { setPlayerId(Number(e.target.value)); setMetric(""); }}>
            {players.map((p) => <option key={p.id} value={p.id}>{followedIds.has(p.id) ? "★ " : ""}{p.name}</option>)}
          </select></label>
          <label>Stat<select value={metric} onChange={(e) => setMetric(e.target.value)}>
            {metrics.map((m) => <option key={m}>{m}</option>)}
          </select></label>
        </div>
        <div aria-live="polite" className="desk-insight">
          {delta ? <><strong>{signed(delta.change)}</strong> {metric.toLowerCase()} in the latest game vs. {delta.mean.toFixed(1)} on average across {delta.count} prior {delta.count === 1 ? "game" : "games"} with data.</>
            : <>{metric} reported in {available} of {rows.length} games. A comparison needs the latest value and a previous result.</>}
        </div>
        <div className="desk-bars" role="group" aria-label={`${player.name}, ${metric} by game`}>
          {rows.map((row, i) => {
            const value = values[i];
            return <Link key={row.id} to={`/game/${row.id}`}>
              <span>{shortDate(row.date)}</span><span>{row.home ? "vs" : "@"} {row.opponent}</span>
              <span className="desk-track" aria-hidden="true">
                <i style={{ left: origin + "%" }} />
                {value != null && <b style={{ left: origin + Math.min(value, 0) * unit + "%", width: Math.abs(value) * unit + "%" }} />}
              </span>
              <strong>{value ?? "—"}</strong>
            </Link>;
          })}
        </div>
        <div className="desk-foot">
          <Link to={`/player/${player.id}?sport=${sport}`}>Analyze {player.name} →</Link>
          <span>{available < rows.length ? "— No reported value. Missing games excluded." : "Choose a game to see the recap."}</span>
          <a href={`https://www.espn.com/${sport.toLowerCase()}/boxscore/_/gameId/${rows.at(-1)!.id}`} target="_blank" rel="noreferrer">Latest box score ↗</a>
        </div>
      </>}
    </section>
  );
}

export default function FormDesk({ sport, games, teams, followed }: Props) {
  const [teamChoice, setTeam] = useState("");
  const [count, setCount] = useState(5);
  const favorites = teams.filter((t) => t.sport === sport);
  const options = favorites.length ? favorites : [...new Map(games.flatMap((g) => [g.home_team, g.away_team])
    .filter((t) => t.abbreviation).map((t) => [t.id, t])).values()];
  const team = options.find((t) => t.abbreviation === teamChoice) ?? options[0];
  const abbr = team?.abbreviation;
  if (!abbr) return null;
  const logo = games.flatMap((g) => [g.home_team, g.away_team]).find((t) => t.abbreviation === abbr && t.logo)?.logo;
  const rows = teamResults(games, abbr, count);
  const summary = scoringSummary(rows);
  const max = Math.max(1, ...rows.flatMap((r) => [r.us, r.them]));
  return (
    <>
      <section className="desk-form" aria-label="Team scoring">
        <div className="desk-top">
          <div className="team-identity">
            {logo && <img src={logo} alt="" onError={(e) => e.currentTarget.hidden = true} />}
            <div><div className="desk-eyebrow">Scoring form · {rows.length} finals</div>
            {options.length > 1 ?
              <select aria-label="Team to analyze" value={abbr} onChange={(e) => setTeam(e.target.value)}>
                {options.map((t) => <option key={t.id} value={t.abbreviation!}>{t.name}</option>)}
              </select> : <h2>{team.name}</h2>}</div>
          </div>
          <div className="desk-period" role="group" aria-label="Game sample">
            {[5, 8].map((n) => <button key={n} aria-pressed={count === n} onClick={() => setCount(n)}>Last {n}</button>)}
          </div>
        </div>
        {!summary ? <p role="status">No scored finals in this feed for {abbr}.</p> : <>
          <div className="desk-numbers" aria-live="polite">
            <div><b>{summary.record}</b>Record</div>
            <div><b>{summary.scored.toFixed(1)}</b>Scored / game</div>
            <div><b>{summary.allowed.toFixed(1)}</b>Allowed / game</div>
            <div><b>{signed(summary.margin)}</b>Avg. margin</div>
          </div>
          <div className="desk-key"><span>{abbr}</span><span>Opponent</span></div>
          <div className="desk-scroll" tabIndex={0} role="group" aria-label="Game scores, oldest to newest">
            <div className="desk-columns">
              {rows.map((r) => <Link key={r.id} to={`/game/${r.id}`} aria-label={`${shortDate(r.date)}, ${abbr} ${r.us}, ${r.opponent} ${r.them}, ${r.outcome}. View game`}>
                <b>{r.us}–{r.them}</b>
                <div aria-hidden="true"><i style={{ height: r.us / max * 100 + "%" }} /><i style={{ height: r.them / max * 100 + "%" }} /></div>
                <strong>{r.outcome} · {r.opponent}</strong>
                <span>{shortDate(r.date)}</span>
              </Link>)}
            </div>
          </div>
          <div className="desk-foot"><span>ESPN · Points by game</span><span>Oldest → newest</span></div>
        </>}
      </section>
      {rows.length > 0 && <PlayerForm key={abbr} team={abbr} sport={sport} followed={followed} rows={rows.slice(-5)} />}
    </>
  );
}
