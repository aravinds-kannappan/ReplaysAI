import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import axios from "axios";
import { apiPath } from "../lib/api";
import { easternDate, monthsFrom, refreshInterval, shiftMonth } from "../lib/calendar";
import type { Game } from "../types";
import ScoreCard from "./ScoreCard";

type Page = { games: Game[]; partial: boolean };
const monthName = (key: string) => new Date(key + "-01T12:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

export default function GameBrowser({ sport }: { sport: string }) {
  const today = easternDate(new Date());
  const months = monthsFrom(today);
  const [period, setPeriod] = useState(() => {
    const saved = sessionStorage.getItem("replaysai:calendar:" + sport);
    return saved && months.includes(saved.slice(0, 7)) ? saved : months[0];
  });
  const [team, setTeam] = useState("");
  const [status, setStatus] = useState("");
  const month = period.slice(0, 7);
  const query = useQuery<Page>({
    queryKey: ["calendar", sport, period],
    queryFn: ({ signal }) => axios.get(apiPath("/api/games/calendar"), { params: { sport, period }, signal }).then((r) => r.data),
    refetchInterval: refreshInterval(period, today),
    retry: false,
  });
  function go(value: string) {
    if (!months.includes(value.slice(0, 7))) return;
    setPeriod(value);
    sessionStorage.setItem("replaysai:calendar:" + sport, value);
  }
  const games = query.data?.games ?? [];
  const teams = [...new Set(games.flatMap((g) => [g.home_team.abbreviation, g.away_team.abbreviation]).filter(Boolean))].sort();
  const results = games.filter((g) => (!status || g.status === status) &&
    (!team || g.home_team.abbreviation === team || g.away_team.abbreviation === team));
  const days = new Map<string, Game[]>();
  for (const g of results) {
    const day = easternDate(new Date(g.game_date!));
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push(g);
  }
  const dayCount = new Date(shiftMonth(month, 1) + "-01T00:00Z").getTime() - new Date(month + "-01T00:00Z").getTime();
  const peak = Math.max(1, ...[...days.values()].map((g) => g.length));
  const sorted = [...days.keys()].sort((a, b) => {
    if (a === today || b === today) return a === today ? -1 : 1;
    if (a > today && b > today) return a.localeCompare(b);
    if (a > today || b > today) return a > today ? 1 : -1;
    return b.localeCompare(a);
  });
  return (
    <section className="calendar dash-panel">
      <div className="desk-eyebrow">ESPN scoreboards · Eastern time</div>
      <h2>Game archive</h2>
      <div className="calendar-row">
        <button className="btn-ghost" aria-label="Previous month" disabled={month === months.at(-1)} onClick={() => go(shiftMonth(month, -1))}>←</button>
        <select value={month} aria-label="Month and year" onChange={(e) => go(e.target.value)}>
          {months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
        </select>
        <button className="btn-ghost" aria-label="Next month" disabled={month === months[0]} onClick={() => go(shiftMonth(month, 1))}>→</button>
        <button className="btn-ghost" onClick={() => { go(months[0]); setTeam(""); setStatus(""); }}>This month</button>
      </div>
      <div className="desk-controls">
        <label>Jump to date<input type="date" min={months.at(-1) + "-01"} max={today} value={period.length === 10 ? period : ""}
          onChange={(e) => go(e.target.value || month)} /></label>
        <label>Team<select value={team} onChange={(e) => setTeam(e.target.value)}>
          <option value="">All teams</option>
          {team && !teams.includes(team) && <option value={team}>{team}</option>}
          {teams.map((t) => <option key={t!}>{t}</option>)}
        </select></label>
        <label>Status<select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All games</option><option value="live">Live</option><option value="final">Final</option><option value="scheduled">Scheduled</option>
        </select></label>
      </div>
      <div className="desk-foot">
        <span role="status">{query.isFetching ? "Checking ESPN…" : query.data ? `${results.length} game${results.length === 1 ? "" : "s"} · ${period.length === 10 ? period : monthName(month)}` : ""}
          {refreshInterval(period, today) && " · Updates every 30s"}</span>
        {period.length === 10 && <button onClick={() => go(month)}>Show full month</button>}
        <button onClick={() => query.refetch()}>Refresh</button>
      </div>
      {query.isError && <p role="alert">Couldn’t refresh the ESPN calendar. {query.data ? "Showing the last successful response." : "Retry or choose another date."}</p>}
      {query.data?.partial && <p role="alert">This scoreboard is incomplete. Try a single date for more detail.</p>}
      {query.data && !results.length && <p className="empty-state">{games.length ? "No games match these filters." : "ESPN returned no games for this period."}</p>}
      {period === month && results.length > 0 && <div className="calendar-volume">
        <div className="desk-foot"><strong>Games by day</strong><span>Select a date to jump to its games</span></div>
        <div className="calendar-days">
          {Array.from({ length: dayCount / 86400000 }, (_, i) => {
            const day = month + "-" + String(i + 1).padStart(2, "0");
            const count = days.get(day)?.length;
            return <button key={day} disabled={!count} aria-current={day === today ? "date" : undefined}
              aria-label={day + (count ? ` · ${count} games` : " · no matching results")}
              onClick={() => document.getElementById(day)?.focus()}>
              <span>{count || ""}</span>
              <i style={{ height: count ? 38 * count / peak : 0 }} />{i + 1}
            </button>;
          })}
        </div>
      </div>}
      <p className="desk-note">Browse ten years by month or day. ESPN may omit games or delay scores. Results include preseason and playoffs when reported.</p>
      {sorted.map((day) => <section key={day}>
        <h3 tabIndex={-1} id={day}>{day === today && "Today · "}{new Date(day + "T12:00Z").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })}</h3>
        <div className="games-grid">{days.get(day)!.map((g) => <ScoreCard key={g.id} game={g} />)}</div>
      </section>)}
    </section>
  );
}
