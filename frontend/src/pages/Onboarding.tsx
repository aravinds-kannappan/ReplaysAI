import Arena from "../components/Arena";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import axios from "axios";
import { apiPath } from "../lib/api";
import {
  getLocalFavoriteTeams, getLocalFollowedPlayers,
  setLocalFavoriteTeams,
  setLocalFollowedPlayers,
  type FollowedPlayer,
} from "../hooks/useUser";
import "./Onboarding.css";

type Team = {
  id: number;
  abbreviation: string;
  name: string;
  sport: string;
  logo?: string | null;
};

type League = "NBA" | "NFL";

function teamKey(team: Pick<Team, "sport" | "abbreviation">) {
  return `${team.sport}:${team.abbreviation}`;
}

const LEAGUE_CARDS: { id: League | "BOTH"; emoji: string; title: string; sub: string }[] = [
  { id: "NBA", emoji: "🏀", title: "NBA", sub: "Pro basketball" },
  { id: "NFL", emoji: "🏈", title: "NFL", sub: "Pro football" },
  { id: "BOTH", emoji: "🏀🏈", title: "Both", sub: "NBA + NFL" },
];

// Per-team card that loads the real ESPN roster and offers one-tap player follows.
function TeamPlayerCard({
  team,
  followedIds,
  onToggle,
}: {
  team: Team;
  followedIds: Set<string>;
  onToggle: (player: FollowedPlayer) => void;
}) {
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(false);
  const { data: roster = [], isLoading, isError, refetch } = useQuery<FollowedPlayer[]>({
    queryKey: ["full-roster", team.id, team.sport],
    queryFn: () =>
      axios.get(apiPath(`/api/teams/${team.id}/players`), { params: { sport: team.sport, full: true } }).then((r) => r.data),
    staleTime: 600_000,
  });
  const matches = roster.filter((p) => `${p.name} ${p.position || ""}`.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <div className="wz-player-card">
      <div className="wz-player-head">
        {team.logo && <img src={team.logo} alt="" />}
        <div>
          <strong>{team.abbreviation}</strong>
          <span>ESPN roster</span>
        </div>
      </div>
      {isLoading ? (
        <p className="loading-text">Loading players…</p>
      ) : isError ? (
        <p role="alert">Couldn’t load the {team.abbreviation} roster. <button className="btn-ghost" onClick={() => refetch()}>Retry</button></p>
      ) : roster.length === 0 ? (
        <p role="status">ESPN lists no players for this team.</p>
      ) : (
        <div>
          <input className="wz-search" type="search" aria-label={`Search ${team.name} roster`} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`Search ${roster.length} players by name or position`} />
          {!matches.length && <p role="status">No matching players.</p>}
          <div className="wz-chip-row">
          {(expanded || search ? matches : matches.slice(0, 10)).map((player) => {
            const on = followedIds.has(`${team.sport}:${player.id}`);
            return (
              <button
                key={player.id} aria-pressed={on}
                className={`wz-player-chip ${on ? "on" : ""}`}
                onClick={() => onToggle({ ...player, sport: team.sport, team: team.abbreviation, team_name: team.name })}
              >
                {player.headshot && <img src={player.headshot} alt="" loading="lazy" />}{player.name}
                {player.position ? <i>{player.position}</i> : null}
                {player.status && player.status !== "Active" && <i>{player.status}</i>}
                <span>{on ? "✓" : "+"}</span>
              </button>
            );
          })}
          </div>
          {!search && matches.length > 10 && <button className="btn-ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "Show suggestions" : `Show all ${matches.length} players`}</button>}
        </div>
      )}
    </div>
  );
}

export default function Onboarding() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [step, setStep] = useState(0);
  const [leagues, setLeagues] = useState<League[]>([]);
  const [selected, setSelected] = useState(() => new Set(getLocalFavoriteTeams().map(teamKey)));
  const [selectedPlayers, setSelectedPlayers] = useState(() =>
    new Map(getLocalFollowedPlayers().map((player) => [`${player.sport}:${player.id}`, player] as [string, FollowedPlayer])));
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [step]);
  const [query, setQuery] = useState("");

  const { data: nbaTeams = [], isLoading: nbaLoading, isError: nbaError, refetch: retryNBA } = useQuery<Team[]>({
    queryKey: ["teams", "NBA"],
    queryFn: () => axios.get(apiPath("/api/teams"), { params: { sport: "NBA" } }).then((r) => r.data),
    staleTime: 600_000,
  });
  const { data: nflTeams = [], isLoading: nflLoading, isError: nflError, refetch: retryNFL } = useQuery<Team[]>({
    queryKey: ["teams", "NFL"],
    queryFn: () => axios.get(apiPath("/api/teams"), { params: { sport: "NFL" } }).then((r) => r.data),
    staleTime: 600_000,
  });

  const followedIds = new Set(selectedPlayers.keys());

  function togglePlayer(player: FollowedPlayer) {
    setSelectedPlayers((prev) => {
      const next = new Map(prev);
      const key = `${player.sport}:${player.id}`;
      if (next.has(key)) next.delete(key);
      else next.set(key, player);
      return next;
    });
  }

  const leagueTeams = [...(leagues.includes("NBA") ? nbaTeams : []), ...(leagues.includes("NFL") ? nflTeams : [])];
  const q = query.trim().toLowerCase();
  const filteredTeams = leagueTeams.filter((team) => team.name.toLowerCase().includes(q) || team.abbreviation.toLowerCase().includes(q));
  const selectedTeams = leagueTeams.filter((t) => selected.has(teamKey(t)));
  const followedPlayers = [...selectedPlayers.values()].filter((p) =>
    selectedTeams.some((t) => t.sport === p.sport && t.abbreviation === p.team));
  const teamsLoading = (leagues.includes("NBA") && nbaLoading) || (leagues.includes("NFL") && nflLoading);
  const teamsError = (leagues.includes("NBA") && nbaError) || (leagues.includes("NFL") && nflError);

  function chooseLeague(id: League | "BOTH") {
    setLeagues(id === "BOTH" ? ["NBA", "NFL"] : [id]);
    setStep(1);
  }

  function toggleTeam(team: Team) {
    setSelected((prev) => {
      const next = new Set(prev);
      const key = teamKey(team);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function finish() {
    if (!selectedTeams.length) return;
    setLocalFavoriteTeams(selectedTeams);
    setLocalFollowedPlayers(followedPlayers);
    window.sessionStorage.setItem("replaysai:league", selectedTeams[0].sport);
    queryClient.invalidateQueries({ queryKey: ["me"] });
    navigate("/feed");
  }

  const stepLabels = ["League", "Teams", "Players"];

  return (
    <div className="wizard">
        <div className="wz-progress">
          {stepLabels.map((label, i) => (
            <div key={label} aria-current={i === step ? "step" : undefined} className={`wz-progress-step ${i === step ? "on" : ""} ${i < step ? "done" : ""}`}>
              <span className="wz-num">{i < step ? "✓" : i + 1}</span>
              <span className="wz-label">{label}</span>
            </div>
          ))}
        </div>

      {/* Step 0 — league */}
      {step === 0 && (
        <div className="wz-panel">
          <p className="wz-kicker">Personalize · No login</p>
          <h1 ref={heading} tabIndex={-1}>Pick your league</h1>
          <p className="wz-sub">Follow teams, compare recent results and explore player stats. Your choices stay on this device.</p>
          <div className="wz-league-cards">
            {LEAGUE_CARDS.map((card) => (
              <button key={card.id} className="wz-league-card" onClick={() => chooseLeague(card.id)}>
                <Arena football={card.id === "NFL"} />
                <span aria-hidden="true" className="wz-league-emoji">{card.emoji}</span>
                <strong>{card.title}</strong>
                <span>{card.sub}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Step 1 — teams */}
      {step === 1 && (
        <div className="wz-panel">
          <p className="wz-kicker">Step 2 of 3</p>
          <h1 ref={heading} tabIndex={-1}>Pick your teams</h1>
          <p className="wz-sub">Choose teams to follow. Your feed, reels, news, picks, stats, and player boards rank around them.</p>
          <input aria-label="Search teams" type="search" className="wz-search" placeholder="Search teams…" value={query} onChange={(e) => setQuery(e.target.value)} />
          {selectedTeams.length > 0 && (
            <div className="wz-selected-summary">
              {selectedTeams.map((t) => (
                <button key={teamKey(t)} aria-label={`Remove ${t.name}`} className="wz-selected-chip" onClick={() => toggleTeam(t)}>{t.abbreviation} ✕</button>
              ))}
            </div>
          )}
          <div className="wz-team-grid">
            {teamsLoading && <p className="empty-state">Loading ESPN teams…</p>}
            {teamsError && <p className="empty-state">Some teams are unavailable. <button className="btn-ghost" onClick={() => { if (nbaError) retryNBA(); if (nflError) retryNFL(); }}>Retry</button></p>}
            {!teamsLoading && !teamsError && filteredTeams.length === 0 && <p className="empty-state">No teams found.</p>}
            {filteredTeams.map((team) => {
              const on = selected.has(teamKey(team));
              return (
                <button key={teamKey(team)} aria-pressed={on} className={`wz-team-card ${on ? "on" : ""}`} onClick={() => toggleTeam(team)}>
                  {team.logo ? <img src={team.logo} alt="" /> : <span className="wz-team-fallback">{team.abbreviation}</span>}
                  <strong>{team.abbreviation}</strong>
                  <span>{team.name}</span>
                </button>
              );
            })}
          </div>
          <div className="wz-nav">
            <button className="btn-ghost" onClick={() => { setStep(0); setQuery(""); }}>← Back</button>
            <button className="btn-hero-primary" disabled={selectedTeams.length === 0} onClick={() => setStep(2)}>
              {selectedTeams.length === 0 ? "Pick at least one team" : `Next: follow players →`}
            </button>
          </div>
        </div>
      )}

      {/* Step 2 — players */}
      {step === 2 && (
        <div className="wz-panel">
          <p className="wz-kicker">Step 3 of 3 · optional</p>
          <h1 ref={heading} tabIndex={-1}>Follow players</h1>
          <p className="wz-sub">Choose players to feature in your feed or continue with teams only.</p>
          <div className="wz-player-grid">
            {selectedTeams.map((team) => (
              <TeamPlayerCard key={teamKey(team)} team={team} followedIds={followedIds} onToggle={togglePlayer} />
            ))}
          </div>
          <div className="wz-nav">
            <button className="btn-ghost" onClick={() => setStep(1)}>← Back</button>
            <button className="btn-hero-primary" onClick={finish}>
              {followedPlayers.length ? `Open my feed (${followedPlayers.length} player${followedPlayers.length !== 1 ? "s" : ""}) →` : "Open my feed →"}
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
