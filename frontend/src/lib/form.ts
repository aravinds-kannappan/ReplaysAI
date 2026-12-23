import type { Game } from "../types";

export type BoxPlayer = { headshot?: string; id: number; name: string; team: string; stats: Record<string, number> };

export function gamesForScope(games: Game[], sport: string, scope: string, favorites: string[]) {
  const teams = new Set(scope === "following" ? favorites : [scope]);
  return games.filter((g) => g.sport === sport && (scope === "league" ||
    [g.home_team, g.away_team].some((t) => t.abbreviation && teams.has(t.abbreviation))));
}

export function teamResults(games: Game[], team: string, count: number) {
  return games.flatMap((g) => {
    if (g.status !== "final" || !Number.isFinite(g.home_score) || !Number.isFinite(g.away_score)) return [];
    const home = g.home_team.abbreviation === team;
    if (!home && g.away_team.abbreviation !== team) return [];
    const us = (home ? g.home_score : g.away_score)!;
    const them = (home ? g.away_score : g.home_score)!;
    const opponent = home ? g.away_team : g.home_team;
    return [{
      id: g.id, date: g.game_date, opponent: opponent.abbreviation || opponent.name || "—", home,
      us, them, outcome: us === them ? "T" : us > them ? "W" : "L",
    }];
  }).sort((a, b) => (a.date || "").localeCompare(b.date || "")).slice(-count);
}

export function average(values: (number | undefined)[]) {
  const valid = values.filter((v): v is number => Number.isFinite(v));
  return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
}

export function scoringSummary(rows: ReturnType<typeof teamResults>) {
  if (!rows.length) return null;
  const count = (outcome: string) => rows.filter((g) => g.outcome === outcome).length;
  return {
    record: [count("W"), count("L"), ...(count("T") ? [count("T")] : [])].join("–"),
    scored: average(rows.map((g) => g.us))!,
    allowed: average(rows.map((g) => g.them))!,
    margin: average(rows.map((g) => g.us - g.them))!,
  };
}

// The latest team game is the comparison point, even when a player missed it.
export function comparison(values: (number | undefined)[]) {
  const previous = values.slice(0, -1).filter((v): v is number => Number.isFinite(v));
  const mean = average(previous);
  const latest = values.at(-1);
  if (mean === null || latest == null || !Number.isFinite(latest)) return null;
  return { count: previous.length, mean, change: latest - mean };
}

export function barScale(values: (number | undefined)[]) {
  const valid = values.filter((v): v is number => Number.isFinite(v));
  const min = Math.min(0, ...valid), max = Math.max(0, ...valid);
  const unit = 100 / (max - min || 1);
  return { origin: -min * unit, unit };
}

// Least squares on game index, retaining gaps in the original time axis.
export function regression(values: (number | undefined)[]) {
  const samples = values.flatMap((y, x) => y != null && Number.isFinite(y) ? [{ x, y }] : []);
  if (samples.length < 3) return null;
  const xMean = average(samples.map((s) => s.x))!;
  const mean = average(samples.map((s) => s.y))!;
  const variance = samples.reduce((sum, s) => sum + (s.x - xMean) ** 2, 0);
  const slope = samples.reduce((sum, s) => sum + (s.x - xMean) * (s.y - mean), 0) / variance;
  const intercept = mean - slope * xMean;
  const total = samples.reduce((sum, s) => sum + (s.y - mean) ** 2, 0);
  const error = samples.reduce((sum, s) => sum + (s.y - intercept - slope * s.x) ** 2, 0);
  return { slope, intercept, r2: total ? Math.max(0, 1 - error / total) : null };
}

// Lead with the player's role. Preserve additional ESPN fields in source order.
export function playerMetrics(sport: string, position: string | undefined, rows: {stats: Record<string, number>}[]) {
  const fields = [...new Set(rows.flatMap((r) => Object.keys(r.stats)))];
  let primary: string[];
  if (sport === "NBA") {
    primary = ["Points", "Threes made", "Three-point %", "Assists", "Rebounds", "Steals", "Blocks", "Personal fouls"];
  } else if (position === "QB" || fields.includes("Passing yards") && !position) {
    primary = ["Passing yards", "Passing TDs", "Completion %", "INTs thrown", "Passer rating", "Sacks taken", "Rushing yards", "Rushing TDs"];
  } else if (fields.includes("Tackles")) {
    primary = ["Tackles", "Solo tackles", "Sacks", "Passes defended", "Interceptions", "Forced fumbles", "Fumble recoveries", "Assisted tackles"];
  } else if (fields.includes("Kicking points")) {
    primary = ["Kicking points", "Field goals made", "Field goal %", "Longest field goal", "Extra points made"];
  } else {
    const receiving = ["Receiving yards", "Receptions", "Targets", "Receiving TDs"];
    const running = ["Rushing yards", "Carries", "Rushing TDs"];
    primary = ["WR", "TE"].includes(position || "") ? [...receiving, ...running] : [...running, ...receiving];
  }
  return [...new Set([...primary.filter((k) => fields.includes(k)), ...fields])];
}

export function metricSummary(rows: {stats: Record<string, number>}[], metric: string) {
  const values = rows.map((row) => row.stats[metric]);
  const valid = values.filter(Number.isFinite);
  return {values, count: valid.length, mean: average(valid), low: Math.min(0, ...valid), high: Math.max(0, ...valid)};
}
