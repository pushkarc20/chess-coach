// Puzzles from your own mistakes: which moves become puzzles, hints, grading and rounds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildPuzzles, hintFor, grade, winFor, newRound, record, roundScore, ROUND_SIZE } from "../js/practice.js";

const samples = JSON.parse(readFileSync(new URL("../samples/samples.json", import.meta.url), "utf8"));

test("puzzles: only the player's own mistakes and blunders, worst first", () => {
  const ps = buildPuzzles(samples.analyses);
  assert.ok(ps.length > 0);
  for (const p of ps) {
    const a = samples.analyses[p.game], m = a.moves[p.ply - 1];
    assert.equal(m.color, a.player_color, "never the opponent's moves");
    assert.ok(["mistake", "blunder"].includes(m.label), "inaccuracies are too fine to be puzzles");
    assert.equal(p.fen, m.fen_before, "the position before the mistake");
    assert.notEqual(p.best_uci, p.played_uci);
  }
  for (let i = 1; i < ps.length; i++) assert.ok(ps[i - 1].win_loss >= ps[i].win_loss);
  assert.deepEqual(buildPuzzles([null, { error: "x" }]), []);
});

test("grading: best move, the game move, close alternatives and misses", () => {
  const p = { best_uci: "f3d4", played_uci: "f3e5" };
  assert.equal(grade(p, "f3d4").verdict, "best");
  assert.equal(grade(p, "f3e5").verdict, "played", "the game move is never accepted");
  assert.equal(grade(p, "a2a3").verdict, "needs_eval", "other moves need Stockfish");
  assert.equal(grade(p, "a2a3", 60, 57).verdict, "good", "within the inaccuracy threshold of the best move");
  assert.equal(grade(p, "a2a3", 60, 55).verdict, "miss", "5 points or more is an inaccuracy, not a solution");
  assert.equal(grade(p, "a2a3", 60, 70).verdict, "good", "better than the engine's pick counts");
  assert.equal(winFor("white", 70), 70); assert.equal(winFor("black", 70), 30);
});

test("hints come from engine facts and never name the move", () => {
  assert.match(hintFor({ facts: { tags: ["missed_mate"], mate_in: 2 } }), /mate in 2/);
  assert.match(hintFor({ facts: { tags: ["best_was_capture"] } }), /capture/);
  assert.match(hintFor({ facts: null }), /threaten/);
  for (const p of buildPuzzles(samples.analyses)) assert.ok(!hintFor(p).includes(p.best_san), "a hint must not give the answer away");
});

test("rounds: up to 10 puzzles, a missed one comes back once", () => {
  const many = Array.from({ length: 23 }, (_, i) => ({ id: `0:${i}` }));
  const r = newRound(many, 0);
  assert.equal(r.queue.length, ROUND_SIZE); assert.equal(r.next, 10);
  record(r, "0:0", true); record(r, "0:1", false); record(r, "0:1", false);
  assert.equal(r.queue.length, 11, "missed once -> one retry, not more");
  assert.deepEqual(roundScore(r), { solved: 1, total: 2 });
  record(r, "0:1", true);
  assert.deepEqual(roundScore(r), { solved: 1, total: 2 }, "the score counts the first try");
  assert.equal(newRound(many, 20).total, 3);
});
