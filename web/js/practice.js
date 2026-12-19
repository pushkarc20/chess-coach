// Practise your own mistakes: each mistake or blunder you made becomes a puzzle.
// The position is the one before your move; the task is to find a better move.
// Everything here comes from the engine analysis. Claude is never asked to judge a move.
// Kept in step with app/practice.py.
import { INACCURACY } from "./analysis.js";

export const ROUND_SIZE = 10;
const PUZZLE_LABELS = ["mistake", "blunder"];

// Puzzles from analysed games, worst mistakes first.
export function buildPuzzles(analyses) {
  const out = [];
  analyses.forEach((a, gi) => {
    if (!a || a.error || !a.moves) return;
    for (const m of a.moves) {
      if (m.color !== a.player_color || !PUZZLE_LABELS.includes(m.label) || !m.best_uci || m.best_uci === m.uci) continue;
      out.push({
        id: `${gi}:${m.ply}`, game: gi, ply: m.ply, fen: m.fen_before, side: m.color,
        move_number: m.move_number, played_san: m.san, played_uci: m.uci, label: m.label,
        best_san: m.best_san, best_uci: m.best_uci, win_loss: m.win_loss, phase: m.phase,
        facts: m.facts || null, key: puzzleKey(m.fen_before, m.uci),
      });
    }
  });
  return out.sort((x, y) => y.win_loss - x.win_loss || x.game - y.game || x.ply - y.ply);
}

// A hint that points the way without giving the move. Uses only engine facts.
export function hintFor(p) {
  const t = p.facts?.tags || [];
  if (t.includes("missed_mate")) return `There is a forced checkmate here${p.facts.mate_in ? ` (mate in ${p.facts.mate_in})` : ""}. Start with checks.`;
  if (t.includes("missed_material_win")) return "You can win material here. Look at checks and captures first.";
  if (t.includes("best_was_check")) return "The best move is a check.";
  if (t.includes("best_was_capture")) return "The best move is a capture.";
  if (t.includes("allowed_mate")) return "Your king is in danger. Your move must deal with your opponent's threat.";
  if (t.includes("hung_piece") || t.includes("moved_piece_undefended")) return "In the game, a piece ended up undefended. Make sure everything stays protected.";
  if (t.includes("allowed_fork")) return "In the game, your opponent got a fork. Look at which squares their pieces can reach.";
  return "Before choosing, ask: what does my opponent threaten, and what are my checks, captures and threats?";
}

// Win chance (0-100) for the side that moved, from an evaluation of the position after the move.
export const winFor = (side, winWhite) => side === "white" ? winWhite : 100 - winWhite;

// Grade an answer.
//  - "best":   the engine's top move
//  - "played": the move from the game (never accepted)
//  - "good":   another move within the inaccuracy threshold of the best move, both evaluated the same way now
//  - "miss":   anything else
// bestWin / moveWin are the mover's win chances after the best move and after the answer.
export function grade(p, uci, bestWin = null, moveWin = null) {
  // The board always promotes to a queen, so an answer is "e7e8q", not "e7e8".
  if (uci === p.best_uci) return { verdict: "best", loss: 0 };
  if (uci === p.played_uci) return { verdict: "played", loss: null };
  if (bestWin == null || moveWin == null) return { verdict: "needs_eval", loss: null };
  const loss = Math.max(0, Math.round((bestWin - moveWin) * 10) / 10);
  return { verdict: loss < INACCURACY ? "good" : "miss", loss };
}

// A round: up to ROUND_SIZE puzzles; missed ones come back once at the end.
export function newRound(puzzles, start = 0) {
  return { queue: puzzles.slice(start, start + ROUND_SIZE).map(p => p.id), next: start + ROUND_SIZE, i: 0,
    results: {}, retried: new Set(), total: Math.min(ROUND_SIZE, Math.max(0, puzzles.length - start)) };
}
export function record(round, id, firstTry) {
  if (!(id in round.results)) round.results[id] = firstTry;
  if (!firstTry && !round.retried.has(id)) { round.retried.add(id); round.queue.push(id); }
}
export const roundScore = r => ({ solved: Object.values(r.results).filter(Boolean).length, total: Object.keys(r.results).length });

// ---------- saved puzzles: missed ones come back after 1, 3, 7, 14 and 30 days ----------
// Kept on the visitor's device only (localStorage). A puzzle is known by its position and the
// move played, so the same mistake is one puzzle however often the game is analysed.
export const INTERVALS = [1, 3, 7, 14, 30];
export const MAX_SAVED = 100;
export const puzzleKey = (fen, uci) => `${fen.split(" ").slice(0, 4).join(" ")}|${uci}`;
export const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export function addDays(day, n) { const d = new Date(`${day}T12:00:00`); d.setDate(d.getDate() + n); return today(d); }

// Only what a later visit needs to show the puzzle and explain it.
export function slim(p, extra = {}) {
  const { fen, side, move_number, played_san, played_uci, label, best_san, best_uci, win_loss, phase, facts, key } = p;
  return { key, fen, side, move_number, played_san, played_uci, label, best_san, best_uci, win_loss, phase,
    facts: facts && { tags: facts.tags || [], mate_in: facts.mate_in ?? null, best_line: (facts.best_line || []).slice(0, 5), refutation: (facts.refutation || []).slice(0, 3) },
    ...extra };
}

// Update the saved list after a first attempt at a puzzle.
//  missed (wrong, hint, skipped or answer shown) -> saved, back tomorrow
//  solved first try -> if saved, it moves up a box; after the last box it is learned and dropped
export function schedule(saved, p, firstTry, day = today()) {
  const list = saved.filter(x => x.key !== p.key), was = saved.find(x => x.key === p.key);
  if (firstTry) {
    if (!was) return saved;
    const box = (was.box || 0) + 1;
    if (box >= INTERVALS.length) return list;
    return [...list, { ...was, box, due: addDays(day, INTERVALS[box]), seen: (was.seen || 0) + 1 }];
  }
  const entry = was ? { ...was, box: 0, due: addDays(day, INTERVALS[0]), seen: (was.seen || 0) + 1 }
    : { ...slim(p, { title: p.title || null, coach: p.coach || null }), box: 0, due: addDays(day, INTERVALS[0]), added: day, seen: 1 };
  return [...list, entry].slice(-MAX_SAVED);
}
export const duePuzzles = (saved, day = today()) => saved.filter(x => x.due <= day).sort((a, b) => a.due.localeCompare(b.due) || b.win_loss - a.win_loss);
export const nextDue = saved => saved.map(x => x.due).sort()[0] || null;
