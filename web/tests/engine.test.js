// Real-engine tests: the browser analysis, driven by the same Stockfish build the page uses
// (stockfish npm package, "lite-single"), must meet the shared answer key.
// Skipped when the package isn't installed (`npm install` in web/ adds it; CI does this).
import { test } from "node:test";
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

test("browser analysis meets the shared answer key", { skip: !stockfish && "stockfish package not installed", timeout: 600000 }, async () => {
  const engine = await nodeEngine().init();
  try {
    for (const spec of key.games) {
      const game = splitPgn(readFileSync(new URL(spec.file, root), "utf8"))[spec.index];
      checkAnswerKey(spec, await analyseGame(engine, game, { depth: 14, username: spec.username }));
    }
  } finally { engine.terminate(); }
});
