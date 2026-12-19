// Progress over time: a small snapshot of a player's numbers each time they get an improvement plan,
// kept on their device (localStorage). The next plan shows what changed. Only counts and averages are
// kept: no games, moves or names of opponents.
import { points } from "./patterns.js";
const round1 = x => Math.round(x * 10) / 10;
const ERR = ["mistake", "blunder"];
export const MAX_SNAPSHOTS = 20;

const gameKey = a => [a.headers.link || a.headers.site || "", a.headers.date || "", a.headers.white || "", a.headers.black || "",
  a.moves?.length || 0].join("|");

export function snapshot(analyses, day) {
  const done = analyses.filter(a => a && !a.error && a.moves);
  if (!done.length) return null;
  let acc = 0, errs = 0, blunders = 0, pts = 0, scored = 0;
  const phase = { opening: [0, 0], middlegame: [0, 0], endgame: [0, 0] };   // [errors, moves]
  for (const a of done) {
    const me = a.player_color;
    acc += a.summary[me].accuracy;
    for (const m of a.moves) {
      if (m.color !== me) continue;
      phase[m.phase][1]++;
      if (ERR.includes(m.label)) { errs++; phase[m.phase][0]++; if (m.label === "blunder") blunders++; }
    }
    const p = points(a); if (p != null) { scored++; pts += p; }
  }
  const n = done.length, per100 = ([e, m]) => m >= 10 ? round1(100 * e / m) : null;
  return {
    day, games: n, keys: done.map(gameKey).sort(),
    accuracy: round1(acc / n), errors_per_game: round1(errs / n), blunders_per_game: round1(blunders / n),
    score_pct: scored ? Math.round(100 * pts / scored) : null,
    opening_errors_per_100: per100(phase.opening), middlegame_errors_per_100: per100(phase.middlegame), endgame_errors_per_100: per100(phase.endgame),
  };
}

// Add a snapshot. The same set of games again replaces the last snapshot instead of adding one.
export function addSnapshot(list, snap) {
  if (!snap) return list;
  const prev = list[list.length - 1];
  const same = prev && prev.keys?.join() === snap.keys.join();
  return [...(same ? list.slice(0, -1) : list), snap].slice(-MAX_SNAPSHOTS);
}

// The rows to show: the latest snapshot against the one before it with different games.
export const METRICS = [
  ["accuracy", "Accuracy", "%", +1],
  ["errors_per_game", "Mistakes + blunders per game", "", -1],
  ["blunders_per_game", "Blunders per game", "", -1],
  ["opening_errors_per_100", "Opening errors per 100 moves", "", -1],
  ["middlegame_errors_per_100", "Middlegame errors per 100 moves", "", -1],
  ["endgame_errors_per_100", "Endgame errors per 100 moves", "", -1],
  ["score_pct", "Score", "%", +1],
];
export function compare(list) {
  const cur = list[list.length - 1], prev = list.length > 1 ? list[list.length - 2] : null;
  if (!cur || !prev) return null;
  const rows = METRICS.filter(([k]) => cur[k] != null && prev[k] != null).map(([k, label, unit, dir]) => {
    const delta = round1(cur[k] - prev[k]);
    // Small changes are noise with a handful of games: call them "about the same".
    const noise = k === "accuracy" || k === "score_pct" ? 2 : k.endsWith("per_100") ? 1 : 0.3;
    const trend = Math.abs(delta) < noise ? "same" : delta * dir > 0 ? "better" : "worse";
    return { key: k, label, unit, before: prev[k], now: cur[k], delta, trend };
  });
  return { since: prev.day, before_games: prev.games, now_games: cur.games, rows };
}
