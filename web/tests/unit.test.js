// Unit tests for the browser code, run with `node --test`. No Stockfish here: a small stand-in
// engine answers instead, so these run anywhere. Real-engine checks are in engine.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Chess } from "../vendor/chess.js";
import { splitPgn, analyseGame, forkedTargets, playLine, classify, momentFacts, fmtEval, gameHeaders, lineSan } from "../js/analysis.js";
import { aggregate, clockStats, timeTroubleLine } from "../js/patterns.js";
import { chesscomGames, lichessGames, lichessTimeClass, lichessUrl } from "../js/sources.js";
import { strict, GAME_SCHEMA, buildGamePrompt, callClaude, demoReview } from "../js/coach.js";

const root = new URL("../../", import.meta.url);
const read = p => readFileSync(new URL(p, root), "utf8");
const SAMPLES = read("sample_games/samples.pgn");

// Stand-in engine: finds mate in one, otherwise calls the position equal and suggests the first legal move.
const fakeEngine = { name: "FakeFish", async analyse(fen) {
  const ch = new Chess(fen);
  for (const m of ch.moves({ verbose: true })) { ch.move(m); const mate = ch.isCheckmate(); ch.undo(); if (mate) return { depth: 20, cp: null, mate: 1, pv: [m.lan] }; }
  const first = ch.moves({ verbose: true })[0];
  return { depth: 20, cp: 0, mate: null, pv: first ? [first.lan] : [] };
} };

test("PGN reading: games, headers, clocks, variations and comments", () => {
  const games = splitPgn(SAMPLES);
  assert.equal(games.length, 3);
  const trap = games[1];
  assert.equal(trap.headers.White, "demo_player");
  assert.equal(trap.moves[0].clock, 603);              // {[%clk 0:10:03]}
  assert.equal(trap.moves[8].san, "Nxf7");
  assert.equal(trap.moves[8].clock, 560);
  const [g] = splitPgn('[Event "x"]\n\n1.e4 {start} e5 (1...c5 2.Nf3) 2. Nf3?! $6 Nc6 ; comment\n3. Bb5 a6 *');
  assert.deepEqual(g.moves.map(m => m.san), ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"]);
  assert.throws(() => splitPgn("1. e4 e5 2. Ke3 Ke6 3. Kxe5"), /illegal move/);
  assert.throws(() => splitPgn(""), /No games/);
});

test("headers: opening falls back to chess.com's ECOUrl", () => {
  const h = gameHeaders({ White: "a", Black: "b", ECOUrl: "https://www.chess.com/openings/Italian-Game-Two-Knights", Site: "Chess.com", Round: "?" });
  assert.equal(h.opening, "Italian Game Two Knights");
  assert.equal(h.link, "Chess.com");
});

test("whole-game analysis: Scholar's mate blunder, clocks, summaries", async () => {
  const [, trap, scholar] = splitPgn(SAMPLES);
  const a = await analyseGame(fakeEngine, scholar, { depth: 14, username: "demo_player" });
  const nf6 = a.moves[5];
  assert.equal(nf6.san, "Nf6");
  assert.equal(nf6.label, "blunder");
  assert.deepEqual(nf6.facts.refutation, ["Qxf7#"]);
  assert.ok(nf6.facts.tags.includes("allowed_mate"));
  assert.equal(a.moves.at(-1).eval_after, "#");
  assert.equal(a.player_color, "white");
  assert.equal(a.summary.black.blunders, 1);
  const t = await analyseGame(fakeEngine, trap, { depth: 14, username: "demo_player" });
  assert.equal(t.moves[8].time_spent, 35);              // 9:50 - 9:20 + 5s increment
  assert.equal(t.engine, "FakeFish");
});

test("forks: a knight hitting king and rook", () => {
  const ch = new Chess("r3k3/2N5/8/8/8/8/8/4K3 b - - 0 1");
  assert.deepEqual(forkedTargets(ch, "c7").sort(), ["king on e8", "rook on a8"]);
});

test("material is counted only after an exchange finishes", () => {
  const fen = new Chess().fen();
  const end = playLine(fen, ["e2e4", "d7d5", "e4d5", "d8d5", "b1c3"], 3);
  assert.equal(end.history().length, 4);                // continued through the recapture, stopped before the quiet move
});

test("labels: thresholds and allowing mate", () => {
  const ev = (winWhite, mateWhite = null) => ({ winWhite, mateWhite, cpWhite: 0, pv: [] });
  assert.equal(classify(0, true, ev(50), ev(50), "w"), "best");
  assert.equal(classify(4.9, false, ev(50), ev(45), "w"), "good");
  assert.equal(classify(5, false, ev(50), ev(45), "w"), "inaccuracy");
  assert.equal(classify(10, false, ev(50), ev(40), "w"), "mistake");
  assert.equal(classify(15, false, ev(50), ev(35), "w"), "blunder");
  assert.equal(classify(1, false, ev(1), ev(0, -2), "w"), "blunder");   // allows a mate that wasn't there
  for (const [cp, txt] of [[0, "+0.0"], [-4, "-0.0"], [150, "+1.5"], [-230, "-2.3"]]) assert.equal(fmtEval({ cpWhite: cp, mateWhite: null }), txt);
  assert.equal(fmtEval({ cpWhite: 9998, mateWhite: 2 }), "M2");
});

test("facts: a bishop left hanging", () => {
  const before = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
  const ch = new Chess(before); ch.move("Ba6"); const after = ch.fen();
  const f = momentFacts(before, after, "f1a6",
    { winWhite: 55, mateWhite: null, cpWhite: 30, pv: ["g1f3", "b8c6", "f1c4", "g8f6"] },
    { winWhite: 20, mateWhite: null, cpWhite: -300, pv: ["b7a6", "g1f3", "g8f6"] }, "w");
  assert.ok(f.tags.includes("loses_material") && f.tags.includes("hung_piece") && f.tags.includes("moved_piece_undefended"));
  assert.equal(f.opponent_reply_captures, "bishop on a6");
  assert.equal(f.material_lost_vs_best, 3);
  assert.deepEqual(lineSan(after, ["b7a6"]), ["bxa6"]);
});

// ---------- patterns (same numbers as tests/test_patterns.py) ----------
const mv = (ply, color, label = "good", phase = "middlegame", clock = null, spent = null) =>
  ({ ply, color, label, phase, clock, time_spent: spent, move_number: Math.ceil(ply / 2) });
const game = (moves, tc = "600", result = "0-1", me = "white", termination = "") =>
  ({ player_color: me, moves, headers: { time_control: tc, result, termination }, summary: { white: { accuracy: 80 }, black: { accuracy: 80 } } });

test("clock stats match the Python version", () => {
  assert.equal(timeTroubleLine(600), 60); assert.equal(timeTroubleLine(180), 30);
  const c = clockStats([game([mv(1, "white", "good", "opening", 598, 2), mv(2, "black", "blunder", "middlegame", 590, 3),
    mv(3, "white", "blunder", "middlegame", 595, 3), mv(5, "white", "good", "middlegame", 500, 95),
    mv(7, "white", "mistake", "middlegame", 45, 10), mv(9, "white", "good", "endgame", 40, 5)], "600", "0-1", "white", "opp won on time")]);
  const rows = Object.fromEntries(c.error_rate_by_think_time.map(r => [r.bucket, r]));
  assert.deepEqual(rows["under 5s"], { bucket: "under 5s", moves: 2, errors: 1, error_pct: 50 });
  assert.equal(rows["5-20s"].moves, 2); assert.equal(rows["over 20s"].errors, 0);
  assert.deepEqual([c.time_trouble.games_reached, c.time_trouble.moves, c.time_trouble.errors], [1, 2, 1]);
  assert.deepEqual(c.avg_think_s_by_phase, { opening: 2, middlegame: 36, endgame: 5 });
  assert.equal(c.lost_on_time, 1);
  assert.equal(clockStats([game([mv(1, "white", "good", "middlegame", 80000, 4000)], "1/86400")]), null);
  assert.equal(clockStats([game([mv(1, "white", "good", "middlegame", 5, 1)], "600", "0-1", "white", "Time forfeit")]).lost_on_time, 1);
  assert.equal(aggregate([game([mv(1, "white")])]).clock, null);
});

// ---------- sources, on the same recorded-format fixtures as the Python tests ----------
const respond = body => ({ ok: true, status: 200, json: async () => body, text: async () => body });
const CC = JSON.parse(read("tests/fixtures/chesscom_api.json"));
const LI = read("tests/fixtures/lichess_export.pgn");

test("chess.com: newest first, one request at a time, stops early", async () => {
  const calls = [];
  const fetchImpl = async url => { calls.push(url); return url in CC ? respond(CC[url]) : { ok: false, status: 404 }; };
  const all = await chesscomGames("pushkarc20", { count: 10, fetchImpl });
  assert.equal(all.length, 5);
  assert.deepEqual(all.map(g => g.time_class), ["rapid", "blitz", "daily", "rapid", "rapid"]);
  calls.length = 0;
  const two = await chesscomGames("pushkarc20", { count: 2, fetchImpl });
  assert.equal(two.length, 2); assert.equal(calls.length, 2);           // archives + newest month only
  assert.equal((await chesscomGames("PushkarC20", { count: 10, timeClasses: ["rapid"], fetchImpl })).at(-2).player_color, "white");
  await assert.rejects(chesscomGames("bad name", { fetchImpl }), /chess.com username/);
  await assert.rejects(chesscomGames("nobody_here", { fetchImpl }), /check the spelling/);
  await assert.rejects(chesscomGames("pushkarc20", { timeClasses: ["classical"], fetchImpl }), /no classical/);
});

test("Lichess: one request, variants skipped, clocks kept", async () => {
  const calls = [];
  const games = await lichessGames("pushkarc20", { count: 10, fetchImpl: async u => { calls.push(u); return respond(LI); } });
  assert.equal(calls.length, 1);
  assert.equal(games.length, 3);
  assert.deepEqual(games.map(g => [g.time_class, g.player_color, g.player_rating]), [["blitz", "white", 1180], ["rapid", "black", 1175], ["daily", "white", 1300]]);
  assert.ok(games[0].pgn.includes("[%clk 0:04:20]"));
  assert.match(lichessUrl("pushkarc20", 5, ["daily", "blitz"]), /perfType=correspondence%2Cblitz/);
  assert.equal(lichessTimeClass("600+5"), "rapid"); assert.equal(lichessTimeClass("-"), "daily");
  await assert.rejects(lichessGames("../etc", { fetchImpl: async () => respond(LI) }), /Lichess username/);
});

// ---------- coach ----------
test("coach: strict schema, prompt, direct browser call", async () => {
  const s = strict(GAME_SCHEMA);
  (function check(o) {
    if (o.type === "object") { assert.equal(o.additionalProperties, false); assert.deepEqual(o.required, Object.keys(o.properties)); Object.values(o.properties).forEach(check); }
    if (o.type === "array") check(o.items);
  })(s);
  const [, trap] = splitPgn(SAMPLES);
  const a = await analyseGame(fakeEngine, trap, { depth: 14, username: "demo_player" });
  assert.match(buildGamePrompt(a, 1050), /improving club player \(about 1050\)/);
  let sent;
  const review = { headline: "h", story: "s", moments: [], opponent_gifts: [], practice: [] };
  const out = await callClaude({ apiKey: "sk-ant-test", model: "claude-haiku-5-5", schema: GAME_SCHEMA, prompt: "p",
    fetchImpl: async (url, init) => { sent = { url, init }; return { ok: true, status: 200, json: async () => ({
      content: [{ type: "thinking", thinking: "" }, { type: "text", text: JSON.stringify(review) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }) }; } });
  assert.equal(sent.url, "https://api.anthropic.com/v1/messages");
  assert.equal(sent.init.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.equal(JSON.parse(sent.init.body).output_config.format.type, "json_schema");
  assert.equal(out.headline, "h"); assert.equal(out._usage.input_tokens, 10);
  await assert.rejects(callClaude({ apiKey: "x", model: "m", schema: GAME_SCHEMA, prompt: "p",
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }) }), /didn't accept that API key/);
  assert.equal(demoReview(a).moments.length, a.key_moments.length);
});
