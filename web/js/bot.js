// A practice bot that plays roughly at a chosen rating.
// Stockfish finds the top few moves; the bot then picks among them, preferring better moves but
// sometimes choosing a worse one, the way a player at that level would. The weaker the rating, the
// more often it settles for a worse move. Ratings are approximate: this is a sparring partner, not
// a rated opponent.
import { winPct } from "./analysis.js";

export const BOT_RATINGS = [600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400];

// Search depth, how many candidate moves to consider, and "temperature": how readily the bot accepts
// a move that loses some winning chances (in win-% points). Interpolated between these anchors.
const ANCHORS = [
  // rating, depth, candidates, temperature
  [600, 5, 8, 14],
  [1000, 7, 6, 8],
  [1400, 9, 5, 4.5],
  [1800, 11, 4, 2.2],
  [2200, 13, 3, 0.9],
  [2400, 14, 2, 0.4],
];
export function botSettings(rating) {
  const r = Math.max(ANCHORS[0][0], Math.min(ANCHORS[ANCHORS.length - 1][0], rating || 1200));
  let i = 0; while (i < ANCHORS.length - 2 && r > ANCHORS[i + 1][0]) i++;
  const [r0, d0, k0, t0] = ANCHORS[i], [r1, d1, k1, t1] = ANCHORS[i + 1], f = (r - r0) / (r1 - r0);
  return { depth: Math.round(d0 + f * (d1 - d0)), multipv: Math.round(k0 + f * (k1 - k0)),
    temperature: Math.round((t0 + f * (t1 - t0)) * 10) / 10 };
}

// Win chance (0-100) for the side to move, from a candidate line's score.
export const candWin = c => c.mate != null ? (c.mate > 0 ? 100 : 0) : winPct(c.cp ?? 0);

// Pick a move: weight each candidate by exp(-loss / temperature). A forced mate in one is never missed
// above 1000, so the bot doesn't look broken.
export function chooseMove(cands, rating, rng = Math.random) {
  if (!cands.length) return null;
  const { temperature } = botSettings(rating);
  const wins = cands.map(candWin), best = Math.max(...wins);
  if (rating >= 1000) { const m1 = cands.find(c => c.mate === 1); if (m1) return m1.uci; }
  const weights = wins.map(w => Math.exp(-(best - w) / temperature));
  let x = rng() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < cands.length; i++) { x -= weights[i]; if (x <= 0) return cands[i].uci; }
  return cands[cands.length - 1].uci;
}

export async function botMove(engine, fen, rating, rng = Math.random) {
  const s = botSettings(rating);
  const cands = await engine.analyseMulti(fen, { depth: s.depth, multipv: s.multipv, movetime: 1500 });
  return chooseMove(cands, rating, rng);
}

// The rating a game's player was playing at, rounded to the bot ladder, or null.
export function nearestRating(r) {
  if (!r) return null;
  return BOT_RATINGS.reduce((a, b) => Math.abs(b - r) < Math.abs(a - r) ? b : a);
}
