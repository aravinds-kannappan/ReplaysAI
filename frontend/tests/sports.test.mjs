import { test } from "node:test";
import assert from "node:assert/strict";
import { playerMetrics, metricSummary, gamesForScope, average, comparison, regression, barScale, scoringSummary, teamResults } from "../src/lib/form.ts";
import { easternDate, monthsFrom, shiftMonth, refreshInterval } from "../src/lib/calendar.ts";
import { readPicks, saveOnDevice } from "../src/lib/picks.ts";

test("season form counts ties and reported zeros, skips live and incomplete results", () => {
  const make = (id, home, away, status = "final") => ({
    id, home_score: home, away_score: away, status, game_date: '2026-12-0'+id,
    home_team: { abbreviation: "BUF" }, away_team: { abbreviation: "NYJ" },
  });
  const games = [make(4, null, 8), make(3, 7, 0), make(1, 0, 0), make(2, 7, 8, "live")];
  const rows = teamResults(games, "NYJ", 5);
  assert.deepEqual(rows.map(g => g.id), [1, 3]);
  assert.deepEqual(scoringSummary(rows), { record: "0–1–1", scored: 0, allowed: 3.5, margin: -3.5 });
  assert.equal(scoringSummary(teamResults(games, "CHI", 5)), null);
});

test("partial player samples preserve gaps and missing latest results", () => {
  assert.equal(average([undefined, NaN]), null);
  assert.equal(comparison([1, 2, undefined]), null);
  assert.deepEqual(comparison([0, undefined, 4, 5]), {count:2, mean:2, change:3});
  assert.deepEqual(barScale([-4, undefined, 6]), {origin:40, unit:10});
});

test("linear fit retains game order, handles flat samples and short windows", () => {
  const fit = regression([2, undefined, 6, 8]);
  assert.ok(Math.abs(fit.intercept - 2) < 1e-10);
  assert.equal(fit.slope, 2);
  assert.equal(fit.r2, 1);
  assert.equal(regression([4, 4, 4]).r2, null);
  assert.equal(regression([undefined, 1, 2]), null);
  assert.equal(regression([5, 4, 3]).slope, -1);
});

test("every month is reachable, including Eastern date rollover, leap years and offseason", () => {
  assert.equal(easternDate(new Date("2027-01-01T02:00:00Z")), "2026-12-31");
  const keys = monthsFrom("2026-12-23");
  assert.equal(new Set(keys).size, 121);
  assert.equal(keys.at(-1), "2016-12");
  assert.ok(keys.includes("2020-08"));
  assert.equal(shiftMonth("2024-03", -1), "2024-02");
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
});

test("only active calendar periods refresh", () => {
  const today = "2026-12-23";
  assert.equal(refreshInterval("2026-12", today), 30000);
  assert.equal(refreshInterval(today, today), 30000);
  assert.equal(refreshInterval("2025-12", today), false);
  assert.equal(refreshInterval("2026-12-22", today), false);
});

test("device fallback survives reads, durable picks take priority and failed storage throws", () => {
  let text;
  const storage = { getItem: () => text, setItem: (_, value) => { text = value; } };
  const pick = { game_id: 7, predicted_winner_team_id: 12 };
  saveOnDevice(storage, pick);
  assert.deepEqual(readPicks(storage, []), [{ ...pick, storage: "device" }]);
  assert.deepEqual(readPicks(storage, [pick]), [pick]);
  assert.throws(() => saveOnDevice({getItem: () => null, setItem: () => {}}, pick));
  assert.throws(() => saveOnDevice({getItem: () => null, setItem: () => {throw Error("quota")}}, pick));
});

test("scoreboard excludes stale league and team results after a switch", () => {
  const game = (sport, home, away) => ({sport, home_team:{abbreviation:home}, away_team:{abbreviation:away}});
  const games = [game("NFL","NE","KC"), game("NBA","BOS","LAL"), game("NBA","NY","BOS"), game("NFL","NY","SEA")];
  assert.deepEqual(gamesForScope(games,"NBA","LAL",[]), [games[1]]);
  assert.deepEqual(gamesForScope(games,"NBA","league",[]), games.slice(1,3));
  assert.deepEqual(gamesForScope(games,"NFL","following",["NY","KC"]), [games[0],games[3]]);
  assert.deepEqual(gamesForScope(games,"NFL","following",[]), []);
});

test("overview prioritizes real fields by role and skips missing observations", () => {
  const nba = [{stats:{Minutes:32, "Personal fouls":0, Points:24}}, {stats:{Points:28}}, {stats:{"Personal fouls":2}}];
  assert.deepEqual(playerMetrics("NBA", "G", nba), ["Points", "Personal fouls", "Minutes"]);
  assert.equal(metricSummary(nba, "Points").mean, 26);
  assert.equal(metricSummary(nba, "Personal fouls").mean, 1);
  assert.equal(metricSummary(nba, "Steals").mean, null);
  const nfl = [{stats:{Carries:1, "Receiving yards":17, "Rushing yards":-2}}];
  assert.equal(playerMetrics("NFL", "WR", nfl)[0], "Receiving yards");
  assert.equal(playerMetrics("NFL", "RB", nfl)[0], "Rushing yards");
  assert.equal(metricSummary(nfl, "Rushing yards").low, -2);
  assert.equal(playerMetrics("NFL", "LB", [{stats:{Sacks:1, Tackles:4}}])[0], "Tackles");
});
