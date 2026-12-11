// Statistics across many analysed games, including clock use. No AI here: Claude later turns
// these numbers into a training plan. Port of app/patterns.py.

export const TAG_LABELS = {
  hung_piece: "Left a piece where it could be taken for free",
  loses_material: "Move lost material",
  allowed_fork: "Allowed a fork",
  allowed_mate: "Allowed a checkmate",
  missed_material_win: "Missed a chance to win material",
  missed_mate: "Missed a checkmate",
  moved_piece_undefended: "Moved a piece to an undefended, attacked square",
};
const THINK_BUCKETS = [["under 5s", 0, 5], ["5-20s", 5, 20], ["over 20s", 20, Infinity]];
const round1 = x => Math.round(x * 10) / 10;
const ERR = ["mistake", "blunder"];

// Starting clock in seconds from a TimeControl like "600" or "180+2"; daily ("1/86400") and unknown -> null.
export function initialSeconds(tc) {
  if (!tc || tc === "-" || tc === "?" || tc.includes("/")) return null;
  const v = parseFloat(tc.split("+")[0]);
  return Number.isFinite(v) ? v : null;
}
export const timeTroubleLine = initial => Math.max(30, 0.1 * initial);

export function points(a) {
  const p = { "1-0": 1, "0-1": 0, "1/2-1/2": 0.5 }[a.headers.result ?? "*"];
  return p == null ? null : a.player_color === "black" ? 1 - p : p;
}

export function clockStats(analyses) {
  let games = 0, lostOnTime = 0;
  const think = { opening: [], middlegame: [], endgame: [] };
  const buckets = Object.fromEntries(THINK_BUCKETS.map(([l]) => [l, { moves: 0, errors: 0 }]));
  const tt = { games_reached: 0, moves: 0, errors: 0 };
  for (const a of analyses) {
    const initial = initialSeconds(a.headers.time_control);
    const mine = a.moves.filter(m => m.color === a.player_color);
    if (!initial || !mine.some(m => m.clock != null)) continue;
    games++;
    const line = timeTroubleLine(initial);
    let reached = false;
    for (const m of mine) {
      const err = ERR.includes(m.label) ? 1 : 0;
      if (m.time_spent != null) {
        think[m.phase].push(m.time_spent);
        for (const [label, lo, hi] of THINK_BUCKETS) if (m.time_spent >= lo && m.time_spent < hi) { buckets[label].moves++; buckets[label].errors += err; }
      }
      if (m.clock != null && m.clock < line) { reached = true; tt.moves++; tt.errors += err; }
    }
    if (reached) tt.games_reached++;
    const term = (a.headers.termination || "").toLowerCase();
    if ((term.includes("on time") || term.includes("time forfeit")) && points(a) === 0) lostOnTime++;  // chess.com / Lichess wording
  }
  if (!games) return null;
  return {
    timed_games: games,
    avg_think_s_by_phase: Object.fromEntries(Object.entries(think).filter(([, v]) => v.length).map(([p, v]) => [p, round1(v.reduce((x, y) => x + y, 0) / v.length)])),
    error_rate_by_think_time: Object.entries(buckets).map(([bucket, b]) => ({ bucket, moves: b.moves, errors: b.errors,
      error_pct: b.moves ? round1(100 * b.errors / b.moves) : null })),
    time_trouble: { ...tt, definition: "under 10% of starting time (min 30s)", error_pct: tt.moves ? round1(100 * tt.errors / tt.moves) : null },
    lost_on_time: lostOnTime,
  };
}

export function aggregate(analyses) {
  const n = analyses.length, results = {}, byColor = { white: [], black: [] }, byOpening = {};
  const errorsByPhase = {}, movesByPhase = {}, tags = {}, firstBlunders = [];
  let errorsTotal = 0;
  for (const a of analyses) {
    const me = a.player_color, pts = points(a);
    const outcome = { 1: "win", 0: "loss", 0.5: "draw" }[pts] ?? "unknown";
    results[outcome] = (results[outcome] || 0) + 1;
    const acc = a.summary[me].accuracy;
    byColor[me].push([acc, pts]);
    const op = (a.headers.opening || a.headers.eco || "Unknown opening").split(/\s+/).slice(0, 4).join(" ");
    byOpening[op] ??= { games: 0, points: 0, accuracy: [] };
    byOpening[op].games++; byOpening[op].points += pts || 0; byOpening[op].accuracy.push(acc);
    let first = null;
    for (const m of a.moves) {
      if (m.color !== me) continue;
      movesByPhase[m.phase] = (movesByPhase[m.phase] || 0) + 1;
      if (ERR.includes(m.label)) {
        errorsTotal++; errorsByPhase[m.phase] = (errorsByPhase[m.phase] || 0) + 1;
        for (const t of m.facts?.tags || []) if (TAG_LABELS[t]) tags[t] = (tags[t] || 0) + 1;
        if (m.label === "blunder" && first == null) first = m.move_number;
      }
    }
    if (first) firstBlunders.push(first);
  }
  const colorLine = c => {
    const rows = byColor[c]; if (!rows.length) return null;
    const pts = rows.map(r => r[1]).filter(p => p != null);
    return { games: rows.length, avg_accuracy: round1(rows.reduce((t, r) => t + r[0], 0) / rows.length),
      score_pct: pts.length ? Math.round(100 * pts.reduce((x, y) => x + y, 0) / pts.length) : null };
  };
  return {
    games: n, results, as_white: colorLine("white"), as_black: colorLine("black"),
    mistakes_and_blunders: errorsTotal, per_game: n ? round1(errorsTotal / n) : 0,
    errors_by_phase: Object.fromEntries(["opening", "middlegame", "endgame"].filter(p => movesByPhase[p])
      .map(p => [p, { errors: errorsByPhase[p] || 0, moves: movesByPhase[p] }])),
    error_types: Object.entries(tags).sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, label: TAG_LABELS[tag], count })),
    clock: clockStats(analyses),
    avg_first_blunder_move: firstBlunders.length ? round1(firstBlunders.reduce((x, y) => x + y, 0) / firstBlunders.length) : null,
    openings: Object.entries(byOpening).map(([opening, v]) => ({ opening, games: v.games, score_pct: Math.round(100 * v.points / v.games),
      avg_accuracy: round1(v.accuracy.reduce((x, y) => x + y, 0) / v.accuracy.length) })).sort((a, b) => b.games - a.games).slice(0, 8),
  };
}
