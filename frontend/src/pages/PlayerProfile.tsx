import { useRef, useState } from "react";
import { useParams, Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import axios from "axios";
import { apiPath } from "../lib/api";
import { average, regression, metricSummary, playerMetrics } from "../lib/form";
import { easternDate } from "../lib/calendar";
import Flight from "../components/Flight";

type Line = {
  id: number; date: string; phase: string; team: string; opponent: string; stats: Record<string, number>;
};
type Log = { name?: string; headshot?: string; position?: string; games: Line[]; omitted: number };

function shortDate(row: Line) {
  return new Date(row.date).toLocaleDateString(undefined, { timeZone: "America/New_York", day: "numeric", month: "short" });
}

function MetricCard({ sample, name, active, onPick }: {
  sample: Line[]; name: string; active: boolean; onPick: () => void;
}) {
  const { values, mean, count, low, high } = metricSummary(sample, name);
  const y = (n: number) => 27 - (n - low) * 24 / (high - low || 1);
  const label = name === "Points" ? "Points · PPG" : name;
  return <button type="button" onClick={onPick} aria-pressed={active} aria-controls="player-trend">
    <span>{label}</span>
    <strong>{mean === null ? "—" : mean.toFixed(1) + (name.endsWith("%") ? "%" : "")}</strong>
    <small>{count}/{sample.length} games</small>
    <svg viewBox="0 0 140 30" preserveAspectRatio="none" aria-hidden="true">
      <path d={`M0 ${y(0)}H140`} stroke="#6683ac" strokeDasharray="3 4" />
      {values.map((v, i) => Number.isFinite(v) && <line key={i}
        x1={(i + .5) * 140 / values.length} x2={(i + .5) * 140 / values.length}
        y1={y(0)} y2={v === 0 ? y(0) - 1.5 : y(v)}
        stroke="currentColor" strokeWidth={Math.min(12, 105 / values.length)}
        opacity={i === values.length - 1 ? 1 : .72} />)}
    </svg>
  </button>;
}

function PlayerChart({ rows, eventId, sport, position }: {
  rows: Line[]; eventId: number; sport: string; position?: string;
}) {
  const [size, setSize] = useState(Math.min(rows.length, 10));
  const index = rows.findIndex((r) => r.id === eventId);
  const initialEnd = index < 0 ? rows.length : Math.max(size, index + 1);
  const [offset, setOffset] = useState(rows.length - initialEnd);
  const [focus, setFocus] = useState<number | undefined>(index < 0 ? undefined : index - initialEnd + size);
  const [showFit, setShowFit] = useState(true);
  const metrics = playerMetrics(sport, position, rows);
  const [choice, setChoice] = useState("");
  const [expanded, setExpanded] = useState(false);
  const overview = useRef<HTMLHeadingElement>(null);
  const chart = useRef<HTMLHeadingElement>(null);
  const metric = metrics.includes(choice) ? choice : metrics[0];
  if (!metric) return <p>No supported statistics for this player in this period.</p>;
  const end = rows.length - offset;
  const sample = rows.slice(end - size, end);
  const values = sample.map((r) => r.stats[metric]);
  const valid = values.filter(Number.isFinite);
  const fit = regression(values);
  const unit = metric.endsWith("%") ? " percentage points" : "";
  const start = fit?.intercept ?? 0, finish = start + (fit?.slope ?? 0) * (size - 1);
  const max = Math.max(1, ...valid, start, finish);
  const min = Math.min(0, ...valid, start, finish);
  const x = (i: number) => size > 1 ? 40 + i / (size - 1) * 630 : 355;
  const y = (value: number) => 216 - (value - min) * 192 / (max - min);
  const active = focus != null && focus < size ? focus : size - 1;
  const current = sample[active];
  return <>
    <div className="overview-heading">
      <div>
        <h2 ref={overview} tabIndex={-1}>Per-game averages</h2>
        <span>{shortDate(sample[0])} – {shortDate(sample.at(-1)!)} · {size} games</span>
      </div>
      <label>Game window<select value={size} onChange={(e) => { setSize(Number(e.target.value)); setOffset(0); setFocus(undefined); }}>
        {[...new Set([5, 10, 20, rows.length].filter((n) => n <= rows.length))].map((n) => <option key={n} value={n}>{n === rows.length ? `All ${n}` : n}</option>)}
      </select></label>
    </div>
    <div role="group" className="metric-cards" aria-label="Choose a metric to analyze">
      {metrics.slice(0, expanded ? metrics.length : 8).map((m) =>
        <MetricCard key={m} name={m} sample={sample} active={metric === m}
          onPick={() => { setChoice(m); chart.current?.focus(); chart.current?.scrollIntoView({block:"start"}); }} />)}
    </div>
    {metrics.length > 8 && <button className="expand-metrics" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? "Show key metrics ↑" : `Show all ${metrics.length} metrics ↓`}
    </button>}
    <p className="desk-note">Select a card to explore its trend. Each chart has its own scale. Averages use reported games only, including game-by-game percentages.
      {sport === "NBA" ? " Steals and blocks capture only part of defense. No matchup or tracking data is available." : " Coverage varies by position. Blocking and coverage assignments are unavailable."}</p>
    <div className="desk-foot">
      <h2 ref={chart} id="player-trend" tabIndex={-1}>{metric}</h2>
      <button onClick={() => { overview.current?.focus(); overview.current?.scrollIntoView(); }}>All metrics ↑</button>
    </div>
    <div className="desk-controls">
      <label>Metric<select value={metric} onChange={(e) => setChoice(e.target.value)}>
        {metrics.map((m) => <option key={m}>{m}</option>)}
      </select></label>
    </div>
    <div className="desk-foot">
      <span>{shortDate(sample[0])} – {shortDate(sample[size - 1])} · {valid.length}/{size} values</span>
      <label><input type="checkbox" checked={showFit} onChange={(e) => setShowFit(e.target.checked)} /> Linear regression</label>
    </div>
    <div className="desk-numbers">
      <div><b>{average(valid)?.toFixed(1) ?? "—"}</b>Mean</div>
      <div><b>{valid.length ? Math.max(...valid) : "—"}</b>High</div>
      <div><b>{fit ? (fit.slope > 0 ? "+" : "") + fit.slope.toFixed(2) : "—"}</b>Trend / game</div>
      <div><b>{fit?.r2?.toFixed(2) ?? "—"}</b>R²</div>
    </div>
    <div className="plot-key"><strong>{metric}</strong><span>{showFit && fit ? "┄ Linear fit" : "Per game"}</span></div>
    <svg className="player-plot" viewBox="0 0 710 240" role="img" aria-label={`${metric} by game. Exact values in the game log below.`}
      onPointerMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const index = Math.round((((e.clientX - rect.left) / rect.width) * 710 - 40) * (size - 1) / 630);
        setFocus(Math.min(size - 1, Math.max(0, index)));
      }}>
      <defs><linearGradient id="plot-wash" x2="0" y2="1"><stop stopColor="currentColor" stopOpacity=".28" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></linearGradient></defs>
      {valid.length === values.length && <polygon fill="url(#plot-wash)" points={`40,216 ${values.map((v, i) => x(i) + "," + y(v)).join(" ")} 670,216`} />}
      {[0, .5, 1].map((f) => <g key={f}>
        <path d={`M40 ${24 + 192 * f}h630`} stroke="#34445a" strokeDasharray="5 4" />
        <text x="34" y={30 + 192 * f} textAnchor="end" fill="#dae3ef" fontSize="14">{+(max - (max - min) * f).toFixed(1)}</text>
      </g>)}
      {values.map((v, i) => v != null && <g key={i}>
        {i > 0 && values[i - 1] != null && <line x1={x(i - 1)} y1={y(values[i - 1])} x2={x(i)} y2={y(v)} stroke="currentColor" strokeWidth="3"/>}
        <circle cx={x(i)} cy={y(v)} r={active === i ? 7 : 4} fill="currentColor" stroke="#061224" strokeWidth="2" />
      </g>)}
      {showFit && fit && <line x1={x(0)} x2={x(size - 1)} y1={y(start)} y2={y(finish)} stroke="#fff1a5" strokeWidth="3" strokeDasharray="8 5"/>}
      <path d={`M${x(active)} 10v220`} stroke="#fff" opacity=".6" />
    </svg>
    <div className="desk-foot" aria-live="polite">
      <Link to={`/game/${current.id}`}>{shortDate(current)} · {current.team} vs {current.opponent ?? "—"} ↗</Link>
      <strong>{metric} · {values[active] ?? "—"}</strong>
    </div>
    <label className="scrubber">Inspect game {active + 1} of {size}
      <input type="range" min={1} max={size} value={active + 1} disabled={size < 2} onChange={(e) => setFocus(Number(e.target.value) - 1)} />
    </label>
    {size < rows.length && <label className="scrubber">Move window · Games {end - size + 1}–{end} of {rows.length}
      <input type="range" min={size} max={rows.length} value={end} onChange={(e) => setOffset(rows.length - Number(e.target.value))} />
    </label>}
    <p className="desk-insight">{fit ? <>
      The fitted line {Math.abs(fit.slope) < .005 ? "is flat" : `${fit.slope > 0 ? "rises" : "falls"} by ${Math.abs(fit.slope).toFixed(2)}${unit} per game`} for {metric.toLowerCase()}.
      {fit.r2 != null ? ` Game order explains ${(fit.r2 * 100).toFixed(0)}% of the variation in this sample.` : " All reported values are equal."}
    </> : "A trend needs at least three reported values."}</p>
    <p className="desk-note">The linear trend uses least squares over game order. Missing values are excluded. Opponents, injuries and playing time can change results. This describes the selected games only.
      {metric.endsWith("%") && " Percentages are per game. Games without an attempt have no percentage."}</p>
    <details className="log-table"><summary>Game log · {metric}</summary>
      <table><thead><tr><th>Date</th><th>Matchup</th><th>{metric}</th></tr></thead>
        <tbody>{sample.map((g, i) => <tr key={g.id}><td><Link to={`/game/${g.id}`}>{shortDate(g)} ↗</Link></td><td>{g.team} vs {g.opponent ?? "—"}</td><td>{values[i] ?? "—"}</td></tr>)}</tbody>
      </table>
    </details>
  </>;
}

export default function PlayerProfile() {
  const { id } = useParams<{ id: string }>();
  const params = new URLSearchParams(useLocation().search);
  const eventId = Number(params.get("event"));
  const sport = params.get("sport") === "NFL" ? "NFL" : "NBA";
  const [season, setSeason] = useState(params.get("season") || "");
  const [phase, setPhase] = useState("");
  const today = easternDate(new Date());
  const year = Number(today.slice(0, 4)), month = Number(today.slice(5, 7));
  const latest = year + (sport === "NBA" ? Number(month >= 9) : -Number(month < 8));
  const query = useQuery<Log>({
    queryKey: ["player", sport, id, season],
    queryFn: ({ signal }) => axios.get(apiPath(`/api/players/${id}`), { signal, params: { sport, season: season || undefined } }).then((r) => r.data),
    retry: false,
  });
  const games = query.data?.games ?? [];
  const phases = [...new Set(games.map((g) => g.phase))];
  const selected = phases.includes(phase) ? phase : games.find((g) => g.id === eventId)?.phase ?? phases.find((p) => /regular/i.test(p)) ?? phases.at(-1);
  const rows = games.filter((g) => g.phase === selected);
  return (
    <main className={`player-lab league-${sport.toLowerCase()}`}>
      <div className="desk-foot"><Link to="/feed">← Feed</Link><Link to="/stats">All players →</Link></div>
      <Flight sport={sport} />
      <section className="desk-form">
        <div className="team-identity">
          {query.data?.headshot && <img src={query.data.headshot} alt="" onError={(e) => e.currentTarget.hidden = true} />}
          <div><span className="desk-eyebrow">{sport} · {rows.at(-1)?.team} {query.data?.position} · ESPN player log</span>
        <h1>{query.data?.name || (query.isLoading ? "Loading player…" : "Player analysis")}</h1></div>
        </div>
        <div className="desk-controls">
          <label>Season<select value={season} onChange={(e) => { setSeason(e.target.value); setPhase(""); }}>
            <option value="">Latest available</option>
            {Array.from({ length: 12 }, (_, i) => latest - i).map((n) => <option key={n} value={n}>{sport === "NFL" ? n : `${n - 1}–${n}`}</option>)}
          </select></label>
          {selected && <label>Competition<select value={selected} onChange={(e) => setPhase(e.target.value)}>{phases.map((p) => <option key={p}>{p}</option>)}</select></label>}
        </div>
        {query.isError && <p role="alert">ESPN game log unavailable. <button className="btn-ghost" onClick={() => query.refetch()}>Retry</button></p>}
        {query.isLoading && <p role="status">Loading reported games…</p>}
        {query.data && !rows.length && <p>No published results here. Try another season.</p>}
        {!!query.data?.omitted && <p>{query.data.omitted} entries without a dated result excluded.</p>}
        {!!rows.length && <PlayerChart key={id + String(selected) + rows.length + eventId} rows={rows} eventId={eventId} sport={sport} position={query.data?.position} />}
        <div className="desk-foot"><a href={`https://www.espn.com/${sport.toLowerCase()}/player/gamelog/_/id/${id}`} target="_blank" rel="noreferrer">ESPN game log ↗</a><span>Reported results only · Eastern time</span></div>
      </section>
    </main>
  );
}
