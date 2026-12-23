import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import axios from "axios";
import type { Game, TeamInfo } from "../types";
import type { BoxPlayer } from "../lib/form";
import { apiPath } from "../lib/api";
import { useNews } from "../hooks/usePredictions";
import Flight from "./Flight";

function kickoff(g: Game, time = false) {
  return g.game_date ? new Date(g.game_date).toLocaleString("en-US", {
    month: "short", day: "numeric", timeZone: "America/New_York",
    ...(time ? { hour: "numeric", minute: "2-digit", timeZoneName: "short" } as const : {}),
  }) : "Date TBD";
}

function Crest({ team }: { team: TeamInfo }) {
  return team.logo ? <img src={team.logo} alt="" onError={(e) => e.currentTarget.hidden = true} /> : null;
}

export function ScoreDesk({ games, sport }: { games: Game[]; sport: string }) {
  const [selected, setSelected] = useState<number>();
  const strip = useRef<HTMLDivElement>(null);
  const live = games.filter((g) => g.status === "live");
  const finals = games.filter((g) => g.status === "final");
  const next = games.filter((g) => g.status === "scheduled");
  const choices = [...live, ...finals.slice(0, 1), ...next.slice(0, 2), ...finals.slice(1, 12), ...next.slice(2, 6)];
  const game = choices.find((g) => g.id === selected) ?? choices[0];
  const scroll = (direction: number) => strip.current?.scrollBy({ left: direction * strip.current.clientWidth * .8 });
  if (!game) return <p className="desk-note">No recent matchups. <Link to="/season">Browse the archive →</Link></p>;
  return <>
    <div className="score-strip">
      <button onClick={() => scroll(-1)} aria-label="Previous scores">‹</button>
      <div className="score-track" ref={strip} role="group" aria-label="Choose a matchup">
        {choices.map((g) => <button key={g.id} aria-pressed={g.id === game.id} onClick={() => setSelected(g.id)}>
          <span>{kickoff(g)} <em className={g.status}>{g.status === "scheduled" ? "Next" : g.status}</em></span>
          {[g.away_team, g.home_team].map((team, i) => <span key={team.id}>
            <Crest team={team} />{team.abbreviation}<b>{(i ? g.home_score : g.away_score) ?? "—"}</b>
          </span>)}
        </button>)}
      </div>
      <button onClick={() => scroll(1)} aria-label="More scores">›</button>
    </div>
    <div className="match-hero" key={game.id}>
      <div className="match-label"><span>{sport} · {kickoff(game, game.status === "scheduled")}</span>
        <Link to={`/game/${game.id}`}>Game center ↗</Link>
      </div>
      <div className="versus">
        <div><Crest team={game.away_team} /><strong>{game.away_team.name}</strong></div>
        <b>{game.away_score ?? "—"}</b>
        <span className={game.status}>{game.status === "scheduled" ? "VS" : game.detail || game.status}</span>
        <b>{game.home_score ?? "—"}</b>
        <div><Crest team={game.home_team} /><strong>{game.home_team.name}</strong></div>
      </div>
      <Flight sport={sport} />
      {game.status === "final" ? <Leaders game={game} /> :
        <Link className="match-action" to={`/game/${game.id}`}>{game.status === "live" ? "Follow the game →" : "Preview matchup & pick a winner →"}</Link>}
    </div>
  </>;
}

function Leaders({ game }: { game: Game }) {
  const [metric, setMetric] = useState("");
  const query = useQuery<BoxPlayer[]>({
    queryKey: ["box", game.sport, game.id],
    queryFn: async () => (await axios.get(apiPath(`/api/games/${game.id}/box-score`), { params: { sport: game.sport } })).data.players,
    staleTime: 600_000,
    retry: false,
  });
  const players = query.data ?? [];
  const keys = (game.sport === "NFL" ? ["Passing yards", "Rushing yards", "Receiving yards", "Tackles"] :
    ["Points", "Rebounds", "Assists", "Steals", "Blocks"]).filter((key) => players.some((p) => Number.isFinite(p.stats[key])));
  const key = keys.includes(metric) ? metric : keys[0];
  if (query.isLoading) return <p className="match-action" role="status">Loading leaders…</p>;
  if (query.isError) return <p className="match-action" role="alert">Box score unavailable. <button onClick={() => query.refetch()}>Retry</button></p>;
  if (!key) return <p className="match-action">No player lines reported.</p>;
  return <div className="match-leaders">
    <div className="metric-tabs" role="group" aria-label="Compare game leaders">
      {keys.map((k) => <button key={k} aria-pressed={key === k} onClick={() => setMetric(k)}>{k.replace(" yards"," yds")}</button>)}
    </div>
    <div className="head-to-head">
      {[game.away_team, game.home_team].map((t) => {
        const p = players.filter((p) => p.team === t.abbreviation && Number.isFinite(p.stats[key]))
          .sort((a,b) => b.stats[key] - a.stats[key])[0];
        if (!p) return <span key={t.id}>{t.abbreviation} · Unavailable</span>;
        return <Link key={t.id} to={`/player/${p.id}?sport=${game.sport}&event=${game.id}`}>
          {p.headshot && <img src={p.headshot} alt="" />}
          <span><strong>{p.name}</strong><small>{t.abbreviation} · Game leader ↗</small></span>
          <b>{p.stats[key]}</b>
        </Link>;
      })}
    </div>
  </div>;
}

export function Headlines({ sport, keywords }: { sport: string; keywords: string[] }) {
  const [personal, setPersonal] = useState(false);
  const [index, setIndex] = useState(0);
  const query = useNews(sport, personal ? keywords : []);
  const articles = (query.data ?? []).filter((a) => a.link);
  const current = articles[index % articles.length];
  return <section className="headlines">
    <div className="section-cap">
      <h2>Headlines</h2>
      {keywords.length ? <button onClick={() => { setPersonal(!personal); setIndex(0); }}>{personal ? "All " + sport : "My teams"} ⇄</button> : <span>ESPN · {sport}</span>}
    </div>
    {query.isLoading ? <p role="status">Loading ESPN news…</p> :
      query.isError ? <p role="alert">News unavailable. <button onClick={() => query.refetch()}>Retry</button></p> :
        !current ? <p className="desk-note">No stories returned for this selection.</p> :
          <>
            <a key={current.id} href={current.link!} target="_blank" rel="noreferrer" className="feature-story">
              {current.image && <img src={current.image} alt="" />}
              <span>ESPN · {current.published && new Date(current.published).toLocaleDateString(undefined,{month:"short",day:"numeric"})}</span>
              <strong>{current.headline} ↗</strong>
            </a>
            {articles.length > 1 && <div className="story-controls">
              <button aria-label="Previous headline" onClick={() => setIndex((index + articles.length - 1) % articles.length)}>←</button>
              <span>{index % articles.length + 1} / {articles.length}</span>
              <button aria-label="Next headline" onClick={() => setIndex((index + 1) % articles.length)}>→</button>
            </div>}
            {articles.filter((a) => a.id !== current.id).slice(0, 3).map((a) => <a className="story-row" key={a.id} href={a.link!} target="_blank" rel="noreferrer">
              {a.image && <img src={a.image} alt="" loading="lazy" />}<strong>{a.headline}</strong>
            </a>)}
          </>}
  </section>;
}
