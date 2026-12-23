import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueries } from "@tanstack/react-query";
import ReactMarkdown from "react-markdown";
import axios from "axios";
import {
  useFeed, useUpcomingGames, useRosterPlayers,
  useCreatePrediction, usePredictions, useSaveRoster, useRosters, usePlayerStats,
  useRankings, useLeaderboard, useMyRank, type Standing,
} from "../hooks/usePredictions";
import { getLocalFavoriteTeams, getLocalFollowedPlayers, useCurrentUser, type FollowedPlayer, type FavoriteTeam } from "../hooks/useUser";
import GameBrowser from "../components/GameBrowser";
import FormDesk from "../components/FormDesk";
import PlayerSearch from "../components/PlayerSearch";
import { ScoreDesk, Headlines } from "../components/ScoreDesk";
import "./Sports.css";
import ScoreCard from "../components/ScoreCard";
import { gamesForScope } from "../lib/form";
import { apiPath } from "../lib/api";
import { getDeviceId } from "../lib/device";
import type { Game } from "../types";

type League = "NBA" | "NFL";
type Tab = "dashboard" | "season" | "stats" | "extras";

const TABS: { id: Tab; label: string; path: string }[] = [
  { id: "dashboard", label: "Home", path: "/feed" },
  { id: "season", label: "Games", path: "/season" },
  { id: "stats", label: "Players", path: "/stats" },
  { id: "extras", label: "Picks & roster", path: "/extras" },
];
const PATH_TO_TAB: Record<string, Tab> = {
  "/feed": "dashboard", "/dashboard": "dashboard", "/season": "season", "/games": "season",
  "/stats": "stats",
  "/extras": "extras", "/picks": "extras", "/predictions": "extras", "/roster": "extras", "/leaderboard": "extras",
};

/* ── Position groups for the stats browser ── */
const POSITION_GROUPS: Record<League, { id: string; label: string; test: (pos: string) => boolean }[]> = {
  NBA: [
    { id: "G", label: "Guards", test: (p) => /^(PG|SG|G)$/.test(p) },
    { id: "F", label: "Forwards", test: (p) => /^(SF|PF|F)$/.test(p) },
    { id: "C", label: "Centers", test: (p) => /^C$/.test(p) },
  ],
  NFL: [
    { id: "QB", label: "Quarterbacks", test: (p) => p === "QB" },
    { id: "RB", label: "Running backs", test: (p) => /^(RB|FB)$/.test(p) },
    { id: "WR", label: "Wide receivers", test: (p) => p === "WR" },
    { id: "TE", label: "Tight ends", test: (p) => p === "TE" },
    { id: "DEF", label: "Defense", test: (p) => /^(DE|DT|NT|EDGE|LB|MLB|OLB|ILB|CB|S|FS|SS|DB)$/.test(p) },
  ],
};

function gameTitle(g?: Game) {
  if (!g) return "";
  return `${g.away_team.abbreviation || g.away_team.name} @ ${g.home_team.abbreviation || g.home_team.name}`;
}

function askAssistant(prompt: string) {
  window.dispatchEvent(new CustomEvent("replaysai:assistant-prompt", { detail: { prompt } }));
}

/* ── What-ifs for the latest game ── */
function WhatIf({ gameId, title }: { gameId?: number; title: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ["whatif", gameId],
    queryFn: () => axios.get(apiPath(`/api/games/${gameId}/whatif`)).then((r) => r.data),
    enabled: !!gameId,
    staleTime: 300_000,
  });
  if (!gameId) return null;
  return (
    <section className="dash-panel">
      <div className="panel-heading"><div><span>What if…</span><h2>{title}</h2></div></div>
      {isLoading ? <p className="loading-text">Running scenarios…</p> : <div className="recap-content"><ReactMarkdown>{typeof data?.scenarios === "string" ? data.scenarios : "No score scenarios available."}</ReactMarkdown></div>}
    </section>
  );
}

/* ── Stats (teams + players) ── */
function StatsBlock({ league, players }: { league: League; players: FollowedPlayer[] }) {
  const leaguePlayers = players.filter((p) => p.sport === league);
  const { data: statMap = {}, isLoading: statsLoading, isError: statsError } = usePlayerStats(league, leaguePlayers.map((p) => p.id));
  if (leaguePlayers.length === 0) return null;
  return (
    <section className="dash-panel">
      <div className="panel-heading"><div><span>Followed players · ESPN season stats</span><h2>Player stats</h2></div></div>
      <div className="stat-cards">
        {leaguePlayers.map((p) => {
          const s = statMap[String(p.id)];
          return (
            <Link key={p.id} to={`/player/${p.id}?sport=${league}`} className="stat-card player">
              <div className="stat-card-head"><strong>{p.name}</strong><span>{p.team || "—"} · {p.position || "—"} {statMap[String(p.id)]?.season}</span></div>
              {s && s.line.length > 0 ? (
                <div className="player-line">{s.line.map((stat) => <div key={stat.label} className="player-stat"><b>{stat.value}</b><span>{stat.label}</span></div>)}</div>
              ) : <p className="empty-state" style={{ padding: "6px 0", fontSize: "0.82rem" }}>{statsLoading ? "Loading stats…" : statsError ? "Stats unavailable." : "No season line published."}</p>}
            </Link>
          );
        })}
      </div>
    </section>
  );
}


/* ── Rosters for the fan's own teams (deduped, cached) ── */
type TeamRosterPlayer = { status?: string; id: number; name: string; position: string | null; team?: string | null; jersey?: string | null; headshot?: string | null };
function useFavoriteTeamRosters(league: League, teams: FavoriteTeam[]) {
  const leagueTeams = useMemo(() => teams.filter((t) => t.sport === league), [teams, league]);
  const results = useQueries({
    queries: leagueTeams.map((t) => ({
      queryKey: ["full-roster", t.id, t.sport],
      queryFn: () => axios.get(apiPath(`/api/teams/${t.id}/players`), { params: { sport: t.sport, full: true } }).then((r) => r.data as TeamRosterPlayer[]),
      staleTime: 600_000,
    })),
  });
  const pool = results.flatMap((r, i) => (r.data ?? []).map((p) => ({ ...p, team: p.team || leagueTeams[i]?.abbreviation || null })));
  return { pool, failed: results.filter((r) => r.isError), isLoading: results.some((r) => r.isLoading), teamCount: leagueTeams.length };
}

/* ── Stats browser scoped to the fan's teams (real ESPN season stats) ── */
function StatsExplorer({ league, teams, followed }: { league: League; teams: FavoriteTeam[]; followed: FollowedPlayer[] }) {
  const { pool, isLoading, teamCount, failed } = useFavoriteTeamRosters(league, teams);
  const followedIds = useMemo(() => new Set(followed.map((p) => p.id)), [followed]);
  const groups = [...POSITION_GROUPS[league], {id: "other", label: "Other positions", test: () => true}];
  const [filter, setFilter] = useState<string>("all");


  const groupOf = (pos: string | null) => groups.find((g) => g.test((pos || "").toUpperCase()));
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const matching = pool.filter((p) => (filter === "all" || groupOf(p.position)?.id === filter) &&
    `${p.name} ${p.team} ${p.position}`.toLowerCase().includes(search.trim().toLowerCase()));
  const visible = matching.slice(page * 12, (page + 1) * 12);
  const shownGroups = groups.map((group) => ({ group, players: visible.filter((p) => groupOf(p.position)?.id === group.id) }))
    .filter((x) => x.players.length);
  const visibleIds = visible.map((p) => p.id);
  const { data: statMap = {}, isLoading: statsLoading, isError: statsError } = usePlayerStats(league, visibleIds);

  if (teamCount === 0) {
    return (
      <section className="dash-panel">
        <div className="panel-heading"><div><span>Your {league} teams</span><h2>Player stats</h2></div></div>
        <p className="empty-state">No {league} teams followed yet. <Link to="/demo">Pick teams →</Link></p>
      </section>
    );
  }
  return (
    <section className="dash-panel">
      <div className="panel-heading">
        <div><span>{league} · ESPN rosters and season lines</span><h2>Player stats</h2></div>
        <button className="btn-ghost" onClick={() => askAssistant(`Break down my ${league} teams' rosters by position this season.`)}>Ask the analyst</button>
      </div>
      <div className="directory-tools">
        <input type="search" placeholder="Filter roster by player or position" aria-label="Filter roster" value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} />
        <span>{matching.length} players</span>
        <button disabled={page === 0} onClick={() => setPage(page - 1)}>← Prev</button>
        <button disabled={matching.length <= (page + 1) * 12} onClick={() => setPage(page + 1)}>Next →</button>
      </div>
      {!!failed.length && <p role="alert">Couldn’t load {failed.length} roster(s). <button onClick={() => failed.forEach((f) => f.refetch())}>Retry</button></p>}
      <div className="stats-filter">
        <button aria-pressed={filter === "all"} className={filter === "all" ? "on" : ""} onClick={() => { setFilter("all"); setPage(0); }}>All positions</button>
        {groups.map((g) => (
          <button key={g.id} aria-pressed={filter === g.id} className={filter === g.id ? "on" : ""} onClick={() => { setFilter(g.id); setPage(0); }}>{g.label}</button>
        ))}
      </div>
      {isLoading && pool.length === 0 && <p className="loading-text">Loading your teams' rosters…</p>}
      {!isLoading && !failed.length && pool.length === 0 && <p className="empty-state">No players listed.</p>}
      {!isLoading && !!pool.length && !shownGroups.length && <p className="empty-state">No players match these filters.</p>}
      {shownGroups.map(({ group, players }) => (
        <div key={group.id} className="stat-pos-group">
          <h3 className="stat-pos-title">{group.label}<span>{players.length}</span></h3>
          <div className="stat-grid">
            {players.map((p) => {
              const line = statMap[String(p.id)]?.line ?? [];
              const isFollowed = followedIds.has(p.id);
              return (
                <Link key={p.id} to={`/player/${p.id}?sport=${league}`} className={`stat-player-card ${isFollowed ? "followed" : ""}`}>
                  <div className="spc-head">
                    {p.headshot ? <img src={p.headshot} alt="" loading="lazy" /> : <span className="spc-ph">{p.position || "—"}</span>}
                    <div className="spc-id"><strong>{p.name}{p.status && p.status !== "Active" && ` · ${p.status}`}{isFollowed && <em className="spc-star" title="You follow this player">★</em>}</strong><span>{p.team || "—"} · {p.position || "—"} {statMap[String(p.id)]?.season}</span></div>
                    {p.jersey && <b className="spc-impact" title="Jersey">#{p.jersey}</b>}
                  </div>
                  {line.length > 0 ? (
                    <div className="spc-line">{line.slice(0, 5).map((s) => <span key={s.label}><b>{s.value}</b>{s.label}</span>)}</div>
                  ) : (
                    <div className="spc-line muted">{statsLoading ? "Loading stats…" : statsError ? "Stats unavailable." : "No season line reported."}</div>
                  )}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}

type LeaderRow = {
  rank: number; user_id: string; display_name: string; total_points: number;
  correct_predictions: number; total_predictions: number; login_streak: number;
};
function LeaderboardPanel() {
  const { data: leaders = [], isLoading } = useLeaderboard() as { data?: LeaderRow[]; isLoading: boolean };
  const { data: mine } = useMyRank() as { data?: { my_rank: number; total_users: number } };
  const myId = getDeviceId();
  return (
    <section className="dash-panel sleeper-board">
      <div className="panel-heading"><div><span>Global picks ladder · points from correct picks</span><h2>Leaderboard</h2></div>
        {mine && <span className="panel-tag">You: #{mine.my_rank} of {mine.total_users}</span>}
      </div>
      {isLoading && <p className="loading-text">Loading the ladder…</p>}
      {!isLoading && leaders.length === 0 && (
        <p className="empty-state">No ranked fans yet. Lock a pick below, and when the game finishes you earn points and appear here.</p>
      )}
      <div className="sleep-table">
        {leaders.map((row) => (
          <div key={row.user_id} className={`sleep-row ${row.user_id === myId ? "me" : ""}`}>
            <b>{row.rank}</b>
            <div>
              <strong>{row.user_id === myId ? "You" : row.display_name}</strong>
              <span>{row.correct_predictions}/{row.total_predictions} correct · {row.login_streak} streak</span>
            </div>
            <em>{row.total_points}</em>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ── Extras: picks / roster / leaders ── */
function PicksPanel({ league }: { league: League }) {
  const { data: upcoming = [], isLoading, isError, refetch } = useUpcomingGames(league);
  const predictions = usePredictions();
  const create = useCreatePrediction();
  const games = upcoming.filter((g) => g.sport === league);
  const pickedFor = new Map((predictions.data ?? []).map((p) => [p.game_id, p]));
  return (
    <section className="dash-panel">
      <div className="panel-heading"><div><span>{league} picks</span><h2>Lock your picks</h2></div></div>
      <p className="desk-note">When online storage is unavailable, picks stay on this device and earn no points.</p>
      {create.isError && <p role="alert">Could not confirm this pick. Please retry.</p>}
      <div className="matchup-board">
        {isLoading && <p role="status">Checking scheduled games…</p>}
        {isError && <p role="alert">Schedule unavailable. <button onClick={() => refetch()}>Retry</button></p>}
        {!isLoading && !isError && games.length === 0 && <p className="empty-state">No scheduled {league} games to pick right now.</p>}
        {games.map((game) => {
          const pick = pickedFor.get(game.id) ?? (create.data?.game_id === game.id ? create.data : undefined);
          const picked = pick?.predicted_winner_team_id;
          return (
            <div key={game.id} className="matchup-card">
              <div className="matchup-top"><span>{game.game_date ? new Date(game.game_date).toLocaleString() : "TBD"}</span><b>{pick?.storage === "device" ? "Device only · No points" : picked ? "Saved" : "Open"}</b></div>
              <div className="matchup-teams">
                {[game.away_team, game.home_team].map((team) => (
                  <button key={team.id} className={picked === team.id ? "selected" : ""} disabled={!!picked || create.isPending || predictions.isLoading} onClick={() => create.mutate({ game_id: game.id, predicted_winner_team_id: team.id! })}>
                    {team.logo && <img alt="" loading="lazy" src={team.logo} />}<strong>{team.name}</strong><span>{team.id === game.away_team.id ? "Away" : "Home"}</span>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
function RosterPanel({ league }: { league: League }) {
  const { data: players = [] } = useRosterPlayers(league) as { data?: { id: number; name: string; team: string | null; position: string | null; impact_score: number }[] };
  const { data: rosters = [] } = useRosters() as { data?: { sport: string; player_ids: number[] }[] };
  const save = useSaveRoster();
  const saved = rosters.find((r) => r.sport === league.toUpperCase());
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const savedPlayerIds = useMemo(() => saved?.player_ids ?? [], [saved?.player_ids]);
  const savedPlayerKey = savedPlayerIds.join(",");
  useEffect(() => {
    const id = window.setTimeout(() => setPicked(new Set(savedPlayerIds)), 0);
    return () => window.clearTimeout(id);
  }, [league, savedPlayerKey, savedPlayerIds]);
  function toggle(id: number) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < 8) next.add(id);
      return next;
    });
  }
  return (
    <section className="dash-panel">
      <div className="panel-heading"><div><span>{league} fantasy</span><h2>Roster ({picked.size}/8)</h2></div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn-primary" disabled={picked.size === 0 || save.isPending} onClick={() => save.mutate({ sport: league, player_ids: [...picked] })}>{save.isPending ? "Saving…" : saved ? "Update" : "Save"}</button>
        </div></div>
      <div className="roster-pool">
        {players.length === 0 && <p className="empty-state">No {league} players yet.</p>}
        {[...players].sort((a, b) => b.impact_score - a.impact_score).slice(0, 30).map((p) => (
          <button key={p.id} className={`roster-player ${picked.has(p.id) ? "on" : ""}`} onClick={() => toggle(p.id)}>
            <div><strong>{p.name}</strong><span>{p.team || "—"} · {p.position || "UTIL"}</span></div><b>{p.impact_score}</b>
          </button>
        ))}
      </div>
    </section>
  );
}

/* ── Standings rail ── */
function StandingsRail({ sport, favs }: { sport: League; favs: Set<string> }) {
  const { data, isLoading, isError, refetch } = useRankings(sport);
  const standings = (data?.[sport] ?? []) as Standing[];
  const [all, setAll] = useState(false);
  return (
    <div className="rail-card">
      <div className="rail-head"><span>{standings[0]?.season} {sport} · ESPN records</span></div>
      {isLoading && <p role="status">Loading records…</p>}
      {isError && <p role="alert">Records unavailable. <button className="btn-ghost" onClick={() => refetch()}>Retry</button></p>}
      {!isLoading && !isError && !standings.length && <p className="empty-state">No records published.</p>}
      {!!standings.length && <>
        <table className="rail-table" aria-label="Teams sorted by win percentage">
          <thead><tr><th>#</th><th>Team</th><th>{sport === "NFL" ? "W–L–T" : "W–L"}</th><th>Win %</th></tr></thead>
          <tbody>{standings.map((s, i) => all || i < 8 || favs.has(s.abbreviation) ? (
            <tr key={s.team_id} className={favs.has(s.abbreviation) ? "fav" : ""}>
              <td className="r-rank">{i + 1}</td><td className="r-team">{s.abbreviation}</td>
              <td className="r-rec">{s.wins}–{s.losses}{sport === "NFL" && `–${s.ties ?? "—"}`}</td>
              <td className="r-pct">{s.win_pct == null ? "—" : (s.win_pct * 100).toFixed(1) + "%"}</td>
            </tr>) : null)}</tbody>
        </table>
        <button className="btn-ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : "All teams"}</button>
      </>}
    </div>
  );
}

/* ── Your teams' key players rail ── */
function LeadersRail({ sport, teams }: { sport: League; teams: FavoriteTeam[] }) {
  const { pool, teamCount, isLoading, failed } = useFavoriteTeamRosters(sport, teams);
  const top = pool.slice(0, 8);
  if (teamCount === 0) return null;
  return (
    <div className="rail-card">
      <div className="rail-head"><span>{sport} · your players</span></div>
      {!!failed.length && <p role="alert">Roster unavailable. <button onClick={() => failed.forEach((f) => f.refetch())}>Retry</button></p>}
      {top.length === 0 ? <p className="empty-state" style={{ padding: "8px 0", fontSize: "0.8rem" }}>{isLoading ? "Loading players…" : failed.length ? "" : "No players listed."}</p> : (
        <div className="rail-leaders">
          {top.map((p, i) => (
            <Link key={p.id} to={`/player/${p.id}?sport=${sport}`} className="rl-row">
              {p.headshot ? <img className="rail-face" src={p.headshot} loading="lazy" alt="" /> : <span className="rl-rank">{i + 1}</span>}
              <div><strong>{p.name}</strong><span>{p.team || "—"} · {p.position || "—"}</span></div>
              {p.jersey && <b>#{p.jersey}</b>}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function Fixtures({ games }: { games: Game[] }) {
  const live = games.filter((g) => g.status === "live");
  const next = games.filter((g) => g.status === "scheduled").slice(0, 3);
  if (!live.length && !next.length) return null;
  return <section className="dash-panel">
    <div className="panel-heading"><div><span>ESPN · Eastern time</span><h2>{live.length ? "Live now" : "Up next"}</h2></div>
      <Link className="btn-ghost" to="/season">Calendar →</Link></div>
    <div className="games-grid compact">{[...live, ...next].map((g) => <ScoreCard key={g.id} game={g} />)}</div>
  </section>;
}

/* ── Your stars: compact season line for followed players ── */
function YourStars({ league, players }: { league: League; players: FollowedPlayer[] }) {
  const leaguePlayers = players.filter((p) => p.sport === league);
  const { data: statMap = {}, isLoading: statsLoading, isError: statsError } = usePlayerStats(league, leaguePlayers.map((p) => p.id));
  if (!leaguePlayers.length) return null;
  return (
    <section className="dash-panel">
      <div className="panel-heading"><div><span>Your stars · {league}</span><h2>Players you follow</h2></div></div>
      <div className="stars-strip">
        {leaguePlayers.map((p) => {
          const line = statMap[String(p.id)]?.line ?? [];
          return (
            <Link key={p.id} to={`/player/${p.id}?sport=${league}`} className="star-chip">
              <div className="star-chip-head"><strong>{p.name}</strong><span>{p.team || "—"} · {p.position || "—"} {statMap[String(p.id)]?.season}</span></div>
              {line.length > 0 ? (
                <div className="star-chip-line">{line.slice(0, 3).map((s) => <span key={s.label}><b>{s.value}</b> {s.label}</span>)}</div>
              ) : (
                <div className="star-chip-line muted">{statsLoading ? "Loading stats…" : statsError ? "Stats unavailable." : "No season line reported."}</div>
              )}
            </Link>
          );
        })}
      </div>
    </section>
  );
}

/* ── Recent results: latest finals for the user's teams ── */
function RecentResults({ games }: { games: Game[] }) {
  const navigate = useNavigate();
  const finals = games.filter((g) => g.status === "final").slice(0, 6);
  if (!finals.length) return null;
  return (
    <section className="dash-panel">
      <div className="panel-heading"><div><span>Recent results · ESPN</span><h2>Latest games</h2></div>
        <button className="btn-ghost" onClick={() => navigate("/season")}>Browse games →</button></div>
      <div className="games-grid compact">{finals.map((g) => <ScoreCard key={g.id} game={g} />)}</div>
    </section>
  );
}

/* ── Feature spotlight (discoverability for narrated reels + newsletter) ── */
function FeatureSpotlight() {
  const navigate = useNavigate();
  return (
    <div className="feature-spotlight">
      <button className="fs-card fs-reel" onClick={() => navigate("/reels")}>
        <span className="fs-badge">EXPLORE</span>
        <strong>AI Reel Director</strong>
        <p>Tell the AI what reel to build in plain language, or launch a full Broadcast mode.</p>
        <span className="fs-go">Open reel director →</span>
      </button>
      <button className="fs-card fs-season" onClick={() => navigate("/newsletter")}>
        <span className="fs-badge">EXPLORE</span>
        <strong>Weekly Newsletter</strong>
        <p>Your personalized sports digest: team results, player stats, hot takes, and picks.</p>
        <span className="fs-go">Read this week's issue →</span>
      </button>
    </div>
  );
}

/* ── Dashboard shell ── */
export default function Feed() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const activeTab: Tab = PATH_TO_TAB[pathname] ?? "dashboard";
  const [league, setLeague] = useState<League>(() => {
    const saved = sessionStorage.getItem("replaysai:league");
    return saved === "NBA" || saved === "NFL" ? saved : getLocalFavoriteTeams()[0]?.sport === "NBA" ? "NBA" : "NFL";
  });
  const [moreOpen, setMoreOpen] = useState(false);
  const [gamesFirst, setGamesFirst] = useState(() => localStorage.getItem("replaysai:order") === "games");
  const [selection, setSelection] = useState("");
  const directory = useQuery<FavoriteTeam[]>({
    queryKey: ["teams", league],
    queryFn: () => axios.get(apiPath("/api/teams"), { params: { sport: league } }).then((r) => r.data),
    staleTime: 600_000,
  });
  const { data: user } = useCurrentUser();
  const favoriteTeams = getLocalFavoriteTeams();
  const followedPlayers = getLocalFollowedPlayers();
  const favorites = favoriteTeams.filter((t) => t.sport === league);
  const scope = selection || (favorites.length ? "following" : "league");
  const teams = scope === "following" ? favorites : (directory.data ?? []).filter((t) => t.abbreviation === scope);
  const feed = useFeed(league, activeTab === "dashboard", scope);
  const games = gamesForScope(feed.data?.games ?? [], league, scope, favorites.map((t) => t.abbreviation));
  const latestFinal = games.find((g) => g.status === "final" && g.home_score != null && g.away_score != null);
  const results = <><Fixtures games={games.filter((g) => g.status !== "live")} /><RecentResults games={games} /></>;
  const rosterTeams = teams.length ? teams : (directory.data ?? []).slice(0, 1);
  const chart = <FormDesk key={league + scope} sport={league} teams={teams} games={games} followed={followedPlayers} />;
  const playerScope = activeTab === "stats" && scope === "league" && rosterTeams.length ? rosterTeams[0].abbreviation : scope;

  return (
    <div className={`dash sports league-${league.toLowerCase()}`}>
      <header className="sports-top">
        <div className="sports-wrap">
          <Link to="/" className="brand-sports"><img src="/replaysai-logo.svg" alt="" />Replays<b>AI</b></Link>
          <div className="league-switch" role="group" aria-label="League">
            {(["NFL", "NBA"] as League[]).map((l) => (
              <button key={l} aria-pressed={l === league} className={l === league ? "active" : ""} onClick={() => {
                sessionStorage.setItem("replaysai:league", l); setSelection(""); setLeague(l);
              }}>{l}</button>
            ))}
          </div>
          <PlayerSearch key={league} sport={league} />
          <Link className="manage-link" to="/demo">＋ {favoriteTeams.length ? "Edit teams" : "Follow teams"}</Link>
        </div>
        <nav className="sports-wrap sports-nav" aria-label="Main">
          {TABS.map((tab) => <button key={tab.id} aria-current={activeTab === tab.id ? "page" : undefined} onClick={() => navigate(tab.path)}>{tab.label}</button>)}
          <Link to="/reels">Reels</Link><Link to="/newsletter">Newsletter</Link>
        </nav>
      </header>
      <main className="sports-wrap sports-content">
        {(activeTab === "dashboard" || activeTab === "stats") && <div className="desk-toolbar">
          <h1>{activeTab === "stats" ? "Player directory" : "Scoreboard"}</h1>
          <select aria-label="Team scope" value={playerScope} onChange={(e) => setSelection(e.target.value)}>
            {!!favorites.length && <option value="following">My teams · {favorites.map((t) => t.abbreviation).join(", ")}</option>}
            {activeTab === "dashboard" && <option value="league">All {league}</option>}
            {directory.data?.map((team) => <option key={team.id} value={team.abbreviation}>{team.name}</option>)}
          </select>
          {directory.isError && <button onClick={() => directory.refetch()}>Retry team list</button>}
          {activeTab === "dashboard" && <>
            <span role="status">{feed.isFetching ? "Updating ESPN…" : feed.data ? `ESPN · ${new Date(feed.dataUpdatedAt).toLocaleTimeString()} · 30s refresh` : "ESPN"}</span>
            <button onClick={() => feed.refetch()} disabled={feed.isFetching}>↻ Refresh</button>
            <button className="order-button" onClick={() => { localStorage.setItem("replaysai:order", gamesFirst ? "charts" : "games"); setGamesFirst(!gamesFirst); }}>
              {gamesFirst ? "Charts first ↑" : "Games first ↑"}
            </button>
          </>}
        </div>}
        {activeTab === "dashboard" && <>
          {feed.isError && <p role="alert">Couldn’t update scores. {games.length ? "Showing the last successful feed." : "Retry or open Games for a specific date."}</p>}
          {feed.data?.partial && <p role="alert">Partial results · Missing {feed.data.unavailable.join(", ")}. Refresh to retry.</p>}
          {feed.isLoading && <p role="status" className="dash-panel desk-note">Loading scores and recent form…</p>}
          {feed.data && !games.length && <p className="empty-state">No matching games in this window. <Link to="/season">Browse dates →</Link></p>}
          <div className="sports-grid" key={league + scope}>
            {!!games.length && <ScoreDesk games={games} sport={league} />}
            <Headlines sport={league} keywords={teams.map((t) => t.name.split(" ").at(-1)!)} />
            <StandingsRail key={league} sport={league} favs={new Set(teams.map((t) => t.abbreviation))} />
          </div>
          <div className="data-band"><span>ESPN · Eastern time · Scores may be delayed</span><Link to="/season">Explore ten years of games →</Link></div>
          {gamesFirst && results}
          {!!games.length && <div className="analytics-grid">{chart}</div>}
          <p className="desk-note">Recent {league} form covers up to {league === "NFL" ? "six" : "three"} season months plus the current scoreboard. {feed.data?.truncated && "Limited to 80 games. "}</p>
          <YourStars league={league} players={followedPlayers} />
          {!gamesFirst && results}
          {!!teams.length && <LeadersRail sport={league} teams={teams} />}
          <details className="dash-more" onToggle={(e) => setMoreOpen((e.target as HTMLDetailsElement).open)}>
            <summary>What-ifs and season stats</summary>
            {moreOpen && (
              <div className="dash-more-body">
                <WhatIf gameId={latestFinal?.id} title={latestFinal ? gameTitle(latestFinal) : ""} />
                <StatsBlock league={league} players={followedPlayers} />
              </div>
            )}
          </details>
          <FeatureSpotlight />
        </>}

        {activeTab === "season" && <GameBrowser key={league} sport={league} />}

        {activeTab === "stats" && (
          <>
            <StatsExplorer key={league + playerScope} league={league} teams={rosterTeams} followed={followedPlayers} />
            <StatsBlock league={league} players={followedPlayers} />
          </>
        )}

        {activeTab === "extras" && (
          <>
            <PicksPanel league={league} />
            <RosterPanel league={league} />
            {user?.scoring_available && <LeaderboardPanel />}
            <section className="dash-panel">
              <div className="panel-heading"><div><span>Your account · points from correct picks</span><h2>Points & badges</h2></div></div>
              {!user ? <p role="status">Checking scoring…</p> : !user.scoring_available ?
                <p className="panel-note">Online scoring is unavailable. Device picks stay in this browser and do not earn points.</p> : <>
              <div className="leaders-stats">
                <div className="dashboard-stat"><strong>{user?.total_points ?? 0}</strong><span>Points</span></div>
                <div className="dashboard-stat"><strong>{user?.login_streak ?? 0}</strong><span>Streak</span></div>
                <div className="dashboard-stat"><strong>{user.total_predictions ? Math.round(user.prediction_accuracy * 100) + "%" : "—"}</strong><span>Accuracy</span></div>
                <div className="dashboard-stat"><strong>{user?.correct_predictions ?? 0}/{user?.total_predictions ?? 0}</strong><span>Correct</span></div>
              </div>
              {(user?.badges ?? []).length > 0 && (
                <div className="badge-row">
                  {(user?.badges ?? []).map((b: { slug: string; name: string; icon: string }) => (
                    <span key={b.slug} className="badge-chip" title={b.name}>{b.icon} {b.name}</span>
                  ))}
                </div>
              )}
              {(user?.total_predictions ?? 0) === 0 && (
                <p className="panel-note">Lock a pick in the board above. When the game finishes, correct picks earn points and badges, and you climb the ladder.</p>
              )}
              </>}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
