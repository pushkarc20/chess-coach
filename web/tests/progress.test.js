// Saved puzzles, progress snapshots and the opening report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildPuzzles, schedule, duePuzzles, nextDue, addDays, INTERVALS, MAX_SAVED, puzzleKey } from "../js/practice.js";
import { snapshot, addSnapshot, compare, MAX_SNAPSHOTS } from "../js/progress.js";
import { openingReport } from "../js/patterns.js";

const samples = JSON.parse(readFileSync(new URL("../samples/samples.json", import.meta.url), "utf8"));
const clone = x => JSON.parse(JSON.stringify(x));

test("saved puzzles: missed -> tomorrow; solved -> longer gaps; learned after the last box", () => {
  const p = buildPuzzles(samples.analyses)[0];
  let s = schedule([], p, true, "2026-12-19");
  assert.deepEqual(s, [], "a puzzle solved first time is not saved");
  s = schedule(s, p, false, "2026-12-19");
  assert.equal(s.length, 1); assert.equal(s[0].due, "2026-12-20"); assert.equal(s[0].box, 0);
  assert.equal(s[0].fen, p.fen); assert.ok(!("game" in s[0]), "no game index: it means nothing on a later visit");
  let day = "2026-12-20";
  for (let box = 1; box < INTERVALS.length; box++) {
    s = schedule(s, p, true, day);
    assert.equal(s[0].box, box); assert.equal(s[0].due, addDays(day, INTERVALS[box])); day = s[0].due;
  }
  assert.deepEqual(schedule(s, p, true, day), [], "learned");
  s = schedule(schedule([], p, false, "2026-12-19"), p, false, "2026-12-25");
  assert.equal(s.length, 1, "the same mistake is one puzzle"); assert.equal(s[0].due, "2026-12-26");
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
  assert.equal(puzzleKey("8/8/8/8/8/8/8/8 w - - 3 40", "e2e4"), "8/8/8/8/8/8/8/8 w - -|e2e4", "move counters don't matter");
});

test("saved puzzles: due today, worst first; capped", () => {
  const ps = buildPuzzles(samples.analyses);
  let s = ps.reduce((acc, p) => schedule(acc, p, false, "2026-12-19"), []);
  assert.equal(duePuzzles(s, "2026-12-19").length, 0);
  assert.equal(duePuzzles(s, "2026-12-20").length, ps.length);
  assert.equal(nextDue(s), "2026-12-20");
  const many = Array.from({ length: MAX_SAVED + 5 }, (_, i) => ({ ...ps[0], key: `k${i}` }));
  assert.equal(many.reduce((acc, p) => schedule(acc, p, false, "2026-12-19"), []).length, MAX_SAVED);
});

test("progress: snapshot numbers, same games replace, comparison direction", () => {
  const a = snapshot(samples.analyses, "2026-12-01");
  assert.equal(a.games, 3); assert.equal(a.blunders_per_game, 1);
  assert.ok(!JSON.stringify(a).includes("fen"), "no moves or positions are kept");
  let list = addSnapshot([], a);
  list = addSnapshot(list, snapshot(samples.analyses, "2026-12-02"));
  assert.equal(list.length, 1, "the same games again replace the snapshot");
  assert.equal(compare(list), null, "nothing to compare with yet");
  const better = clone(samples.analyses.slice(1));
  list = addSnapshot(list, snapshot(better, "2026-12-19"));
  const c = compare(list);
  assert.equal(c.since, "2026-12-02");
  const blunders = c.rows.find(r => r.key === "blunders_per_game");
  assert.equal(blunders.trend, "worse"); assert.equal(blunders.before, 1); assert.equal(blunders.now, 1.5);
  const acc = c.rows.find(r => r.key === "accuracy");
  assert.equal(acc.trend, acc.delta <= -2 ? "worse" : acc.delta >= 2 ? "better" : "same");
  for (let i = 0; i < 30; i++) list = addSnapshot(list, { ...a, keys: [String(i)] });
  assert.equal(list.length, MAX_SNAPSHOTS);
});

test("openings: results by opening and colour; a repeated mistake is found", () => {
  const rep = openingReport(samples.analyses);
  const italian = rep.find(r => r.opening.startsWith("Italian"));
  assert.equal(italian.losses, 1); assert.equal(italian.earliest_mistake.san, "Nxe5"); assert.equal(italian.earliest_mistake.best_san, "Nxd4");
  const twice = [samples.analyses[1], clone(samples.analyses[1])];
  twice[1].headers.date = "2026.12.05";
  const r = openingReport(twice)[0];
  assert.equal(r.games, 2); assert.equal(r.repeated_mistake.san, "Nxe5"); assert.equal(r.repeated_mistake.games, 2);
  assert.equal(r.score_pct, 0);
});
