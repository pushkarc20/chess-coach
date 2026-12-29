// Real-engine tests: the browser analysis, driven by the same Stockfish build the page uses
// (stockfish npm package, "lite-single"), must meet the shared answer key.
// Skipped when the package isn't installed (`npm install` in web/ adds it; CI does this).
import { test, after } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Engine } from "../js/engine.js";
import { splitPgn, analyseGame } from "../js/analysis.js";
import { checkAnswerKey } from "./answer_key.js";

const root = new URL("../../", import.meta.url);
const key = JSON.parse(readFileSync(new URL("tests/golden/answer_key.json", root), "utf8"));
let stockfish = null;
try { stockfish = createRequire(import.meta.url)("stockfish"); } catch { /* not installed */ }

// Node API of the stockfish package: the line handler is passed in, commands go to processCommand().
function nodeEngine() {
  let cb = null;
  const sf = stockfish("lite-single", line => { if (typeof line === "string") cb?.(line); });
  return new Engine({ send: c => sf.processCommand(c), onLine: f => { cb = f; }, terminate: () => sf.terminate?.() });
}

// One engine for the whole file: the npm package can't start a second one in the same process.
let shared = null;
const engineOnce = () => shared ??= nodeEngine().init();
after(async () => { if (shared) (await shared).terminate(); });

test("browser analysis meets the shared answer key", { skip: !stockfish && "stockfish package not installed", timeout: 600000 }, async () => {
  const engine = await engineOnce();
  for (const spec of key.games) {
    const game = splitPgn(readFileSync(new URL(spec.file, root), "utf8"))[spec.index];
    checkAnswerKey(spec, await analyseGame(engine, game, { depth: 14, username: spec.username }));
  }
});

test("the practice bot: several candidate moves, legal, and it takes mate in one", { skip: !stockfish && "stockfish package not installed", timeout: 120000 }, async () => {
  const assert = (await import("node:assert/strict")).default;
  const { Chess } = await import("../vendor/chess.js");
  const { botMove } = await import("../js/bot.js");
  const engine = await engineOnce();
  {
    const start = new Chess().fen();
    const lines = await engine.analyseMulti(start, { depth: 8, multipv: 4 });
    assert.equal(lines.length, 4, "four candidate moves");
    assert.equal(new Set(lines.map(l => l.uci)).size, 4, "all different");
    for (const l of lines) assert.ok(new Chess().move({ from: l.uci.slice(0, 2), to: l.uci.slice(2, 4) }), `${l.uci} is legal`);
    // MultiPV is back to 1: a normal search still works the same way afterwards.
    const one = await engine.analyse(start, { depth: 8 });
    assert.ok(one.pv.length > 0);
    // White to move, mate in one with Qxf7#.
    const scholar = "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4";
    for (const r of [1000, 1600, 2400]) assert.equal(await botMove(engine, scholar, r), "h5f7");
    // A weak bot still plays legal moves.
    for (let i = 0; i < 5; i++) {
      const mv = await botMove(engine, start, 600);
      assert.ok(new Chess().move({ from: mv.slice(0, 2), to: mv.slice(2, 4) }));
    }
  }
});
