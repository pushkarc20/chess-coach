// Whole-game analysis in the browser: Stockfish evaluates every position, and this module turns
// the evaluations into move labels and checkable facts. A line-by-line port of app/engine.py;
// tests/golden/answer_key.json checks both versions against the same expectations.
import { Chess } from "../vendor/chess.js";

export const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const PIECE_NAME = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
export const INACCURACY = 5, MISTAKE = 10, BLUNDER = 15;   // win-probability thresholds (Lichess)
export const MATE_CP = 10000;
// Every position is searched to at least MIN_DEPTH (below 14 sacrifices get mislabelled);
// deeper search is time-boxed so a long game can't take minutes.
export const MIN_DEPTH = 14, POSITION_MS = 800, RECHECK_MS = 2000;
const FLAGGED = ["inaccuracy", "mistake", "blunder"];
const round1 = x => Math.round(x * 10) / 10;

// ---------- small helpers ----------
export const winPct = cp => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
export const moveAccuracy = (before, after) =>
  Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * Math.max(0, before - after)) - 3.1669));

const pieces = ch => ch.board().flat().filter(Boolean);
export const material = (ch, color) => pieces(ch).filter(p => p.color === color).reduce((t, p) => t + PIECE_VALUE[p.type], 0);
export const materialDiff = (ch, color) => material(ch, color) - material(ch, color === "w" ? "b" : "w");
const fullmove = ch => +ch.fen().split(" ")[5];

export function phase(ch) {
  const nonPawn = pieces(ch).filter(p => p.type !== "p" && p.type !== "k").reduce((t, p) => t + PIECE_VALUE[p.type], 0);
  if (nonPawn <= 26) return "endgame";
  if (fullmove(ch) <= 10) return "opening";
  return "middlegame";
}

export function tryMove(ch, uci) {
  try { return ch.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); }
  catch { return null; }
}

export function lineSan(fen, pv, limit = 6) {
  const ch = new Chess(fen), out = [];
  for (const uci of pv.slice(0, limit)) { const m = tryMove(ch, uci); if (!m) break; out.push(m.san); }
  return out;
}

// Play at least `plies` moves of a line, then keep going while captures/checks continue,
// so material is never counted in the middle of an exchange.
export function playLine(fen, pv, plies, maxPlies = 12) {
  const ch = new Chess(fen);
  for (const [i, uci] of pv.slice(0, maxPlies).entries()) {
    const wasCheck = ch.inCheck();
    const m = tryMove(ch, uci);
    if (!m) break;
    if (i >= plies && !(m.captured || wasCheck || ch.inCheck())) { ch.undo(); break; }
  }
  return ch;
}

// Valuable enemy pieces attacked by the piece on `square` (to spot forks).
export function forkedTargets(ch, square) {
  const piece = ch.get(square);
  if (!piece) return [];
  const targets = [];
  for (const row of ch.board()) for (const t of row) {
    if (!t || t.color === piece.color) continue;
    if (!ch.attackers(t.square, piece.color).includes(square)) continue;
    const worthIt = t.type === "k" || PIECE_VALUE[t.type] > PIECE_VALUE[piece.type]
      || (PIECE_VALUE[t.type] >= 3 && !ch.isAttacked(t.square, t.color));
    if (worthIt) targets.push(`${PIECE_NAME[t.type]} on ${t.square}`);
  }
  return targets;
}

// ---------- evaluation ----------
export async function evaluate(engine, fen, depth, maxMs) {
  const ch = new Chess(fen);
  if (ch.isCheckmate()) {  // the side to move is mated
    const white = ch.turn() === "w";
    return { cpWhite: white ? -MATE_CP : MATE_CP, mateWhite: 0, winWhite: white ? 0 : 100, pv: [] };
  }
  if (ch.isStalemate() || ch.isInsufficientMaterial() || +fen.split(" ")[4] >= 150) {
    return { cpWhite: 0, mateWhite: null, winWhite: 50, pv: [] };
  }
  const floor = Math.min(depth, MIN_DEPTH);
  let info = await engine.analyse(fen, { depth: floor });                       // guaranteed minimum
  if (depth > floor) {
    const deeper = await engine.analyse(fen, { depth, movetime: maxMs });        // time-boxed
    if (deeper.depth >= info.depth) info = deeper;
  }
  const sign = ch.turn() === "w" ? 1 : -1;
  const mateWhite = info.mate != null ? info.mate * sign : null;
  const cpWhite = mateWhite != null ? (mateWhite > 0 ? MATE_CP - mateWhite : -MATE_CP - mateWhite) : info.cp * sign;
  const winWhite = mateWhite != null ? (mateWhite > 0 ? 100 : 0) : winPct(cpWhite);
  return { cpWhite, mateWhite, winWhite, pv: info.pv };
}

export function fmtEval(ev) {
  if (ev.mateWhite != null) {
    if (ev.mateWhite === 0) return "#";
    return ev.mateWhite > 0 ? `M${ev.mateWhite}` : `-M${Math.abs(ev.mateWhite)}`;
  }
  const v = ev.cpWhite / 100;
  return (v >= 0 ? "+" : "") + v.toFixed(1);   // same as Python's f"{v:+.1f}"
}

export function classify(loss, wasBest, before, after, mover) {
  if (wasBest) return "best";
  const sign = mover === "w" ? 1 : -1;
  const hadMate = before.mateWhite != null && before.mateWhite * sign > 0;
  const allowsMate = after.mateWhite != null && after.mateWhite * sign < 0
    && !(before.mateWhite != null && before.mateWhite * sign < 0);
  if (allowsMate || loss >= BLUNDER) return "blunder";
  if (loss >= MISTAKE || (hadMate && !(after.mateWhite != null && after.mateWhite * sign > 0))) return "mistake";
  if (loss >= INACCURACY) return "inaccuracy";
  return "good";
}

// ---------- PGN reading ----------
const HEADER_RE = /^\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/;
const parseClock = c => { const m = c.match(/\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]/); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null; };

function parseMovetext(text) {
  const moves = [];
  let depth = 0, i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "{") { const j = text.indexOf("}", i); const body = text.slice(i + 1, j < 0 ? text.length : j);
      if (depth === 0 && moves.length) { const clk = parseClock(body); if (clk != null) moves.at(-1).clock = clk; }
      i = j < 0 ? text.length : j + 1; continue; }
    if (c === ";") { const j = text.indexOf("\n", i); i = j < 0 ? text.length : j + 1; continue; }
    if (c === "(") { depth++; i++; continue; }
    if (c === ")") { depth--; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    let j = i; while (j < text.length && !/[\s{}();]/.test(text[j])) j++;
    let tok = text.slice(i, j); i = j;
    if (depth > 0) continue;
    tok = tok.replace(/^\d+\.+/, "");
    if (!tok || tok.startsWith("$") || ["1-0", "0-1", "1/2-1/2", "*"].includes(tok)) continue;
    moves.push({ san: tok.replace(/[!?]+$/, ""), clock: null });
  }
  return moves;
}

export function splitPgn(text) {
  const games = [];
  let cur = null, inMoves = false;
  for (const line of String(text).replace(/\r\n?/g, "\n").split("\n")) {
    const h = line.trim().match(HEADER_RE);
    if (h) {
      if (!cur || inMoves) { cur = { headers: {}, movetext: "" }; games.push(cur); inMoves = false; }
      cur.headers[h[1]] = h[2].replace(/\\(.)/g, "$1");
    } else if (line.trim()) {
      if (!cur) { cur = { headers: {}, movetext: "" }; games.push(cur); }
      inMoves = true; cur.movetext += line + "\n";
    }
  }
  if (!games.length) throw new Error("No games found in the PGN.");
  return games.map(g => {
    const startFen = g.headers.FEN || new Chess().fen();
    const ch = new Chess(startFen);
    const moves = parseMovetext(g.movetext);
    for (const m of moves) {
      let r; try { r = ch.move(m.san); } catch { r = null; }
      if (!r) throw new Error(`Could not read the PGN: illegal move ${m.san}`);
      m.uci = r.lan; m.san = r.san;
    }
    return { headers: g.headers, startFen, moves, pgn: toPgn(g.headers, moves) };
  });
}

function toPgn(headers, moves) {
  const head = Object.entries(headers).map(([k, v]) => `[${k} "${String(v).replace(/[\\"]/g, "\\$&")}"]`).join("\n");
  const fmt = s => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const ch = new Chess(headers.FEN || undefined);
  const body = moves.map(m => {
    const num = ch.turn() === "w" ? `${fullmove(ch)}. ` : "";
    ch.move(m.san);
    return num + m.san + (m.clock != null ? ` {[%clk ${fmt(m.clock)}]}` : "");
  }).join(" ");
  return `${head}\n\n${body} ${headers.Result || "*"}\n`;
}

export function gameHeaders(h) {
  const opening = h.Opening || ((h.ECOUrl || "").split("/").at(-1).replace(/-/g, " ") || null);
  const out = { white: h.White, black: h.Black, white_elo: h.WhiteElo, black_elo: h.BlackElo, result: h.Result,
    date: h.Date, time_control: h.TimeControl, termination: h.Termination, eco: h.ECO, opening, link: h.Link || h.Site };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v != null && v !== "" && v !== "?"));
}

export function playerColor(h, username, color) {
  const u = (username || "").trim().toLowerCase();
  if (u && (h.White || "").toLowerCase() === u) return "w";
  if (u && (h.Black || "").toLowerCase() === u) return "b";
  return (color || "").toLowerCase().startsWith("b") ? "b" : "w";
}

const increment = tc => { const p = (tc || "").split("+"); return p.length > 1 && !isNaN(+p[1]) ? +p[1] : 0; };

// ---------- main entry point ----------
export async function analyseGame(engine, game, { depth = 16, username = null, color = null, progress = () => {} } = {}) {
  if (!game.moves.length) throw new Error("That game has no moves.");
  depth = Math.max(MIN_DEPTH, depth);
  const me = playerColor(game.headers, username, color);
  const inc = increment(game.headers.TimeControl);

  const ch = new Chess(game.startFen), fens = [ch.fen()];
  for (const m of game.moves) { ch.move(m.san); fens.push(ch.fen()); }
  const evals = [];
  for (const [k, f] of fens.entries()) { evals.push(await evaluate(engine, f, depth, POSITION_MS)); progress("positions", k + 1, fens.length); }
  const rechecked = new Set();

  const judge = i => {
    const mover = fens[i].split(" ")[1];
    const before = evals[i], after = evals[i + 1];
    const wBefore = mover === "w" ? before.winWhite : 100 - before.winWhite;
    const wAfter = mover === "w" ? after.winWhite : 100 - after.winWhite;
    const best = before.pv[0] || null;
    const wasBest = best === game.moves[i].uci;
    const loss = wasBest ? 0 : Math.max(0, wBefore - wAfter);
    return { mover, before, after, wBefore, wAfter, best, wasBest, loss, label: classify(loss, wasBest, before, after, mover) };
  };

  const moves = [], lastClock = { w: null, b: null };
  for (const [i, gm] of game.moves.entries()) {
    let j = judge(i);
    if (FLAGGED.includes(j.label)) {  // double-check before accusing: sacrifices often look bad at normal depth
      for (const k of [i, i + 1]) if (!rechecked.has(k)) {
        evals[k] = await evaluate(engine, fens[k], depth + 6, RECHECK_MS); rechecked.add(k); progress("rechecks", rechecked.size, null);
      }
      j = judge(i);
    }
    const beforeCh = new Chess(fens[i]);
    let spent = null;
    if (gm.clock != null && lastClock[j.mover] != null) spent = round1(Math.max(0, lastClock[j.mover] - gm.clock + inc));
    if (gm.clock != null) lastClock[j.mover] = gm.clock;
    const bestSan = j.best ? (lineSan(fens[i], [j.best], 1)[0] || null) : null;
    const mv = {
      ply: i + 1, move_number: fullmove(beforeCh), color: j.mover === "w" ? "white" : "black",
      san: gm.san, uci: gm.uci, fen_before: fens[i], fen_after: fens[i + 1],
      eval_after: fmtEval(j.after), cp_white_after: Math.max(-1000, Math.min(1000, j.after.cpWhite)),
      win_white_after: round1(j.after.winWhite), win_loss: round1(j.loss),
      accuracy: round1(j.wasBest ? 100 : moveAccuracy(j.wBefore, j.wAfter)),
      label: j.label, phase: phase(beforeCh), best_san: bestSan, best_uci: j.best,
      clock: gm.clock, time_spent: spent,
    };
    if (FLAGGED.includes(j.label)) mv.facts = momentFacts(fens[i], fens[i + 1], gm.uci, j.before, j.after, j.mover, i > 0 ? fens[i - 1] : null);
    moves.push(mv);
  }

  const sideStats = c => {
    const ms = moves.filter(m => m.color === c), accs = ms.map(m => Math.max(m.accuracy, 1));
    const arith = accs.length ? accs.reduce((a, b) => a + b, 0) / accs.length : 0;
    const harm = accs.length ? accs.length / accs.reduce((a, b) => a + 1 / b, 0) : 0;
    return { accuracy: round1((arith + harm) / 2), inaccuracies: ms.filter(m => m.label === "inaccuracy").length,
      mistakes: ms.filter(m => m.label === "mistake").length, blunders: ms.filter(m => m.label === "blunder").length };
  };
  const myColor = me === "w" ? "white" : "black";
  const key = moves.filter(m => m.color === myColor && FLAGGED.includes(m.label)).sort((a, b) => b.win_loss - a.win_loss).slice(0, 6);
  const gifts = moves.filter(m => m.color !== myColor && ["mistake", "blunder"].includes(m.label)).sort((a, b) => b.win_loss - a.win_loss).slice(0, 3);
  return {
    headers: gameHeaders(game.headers), player_color: myColor, engine: engine.name, depth,
    start_fen: fens[0], final_fen: fens.at(-1), start_win_white: round1(evals[0].winWhite), moves,
    summary: { white: sideStats("white"), black: sideStats("black") },
    key_moments: key.map(m => m.ply).sort((a, b) => a - b),
    missed_chances: gifts.map(m => m.ply).sort((a, b) => a - b),
  };
}

// Concrete, checkable facts about a bad move, so explanations stay grounded.
export function momentFacts(beforeFen, afterFen, moveUci, before, after, mover, baselineFen = null) {
  const sign = mover === "w" ? 1 : -1;
  const facts = { eval_before: fmtEval(before), eval_after: fmtEval(after),
    best_line: lineSan(beforeFen, before.pv, 6), refutation: lineSan(afterFen, after.pv, 6), tags: [] };
  const baseline = new Chess(baselineFen || beforeFen), afterCh = new Chess(afterFen);

  const playedEnd = playLine(afterFen, after.pv, 3), bestEnd = playLine(beforeFen, before.pv, 4);
  const lost = materialDiff(bestEnd, mover) - materialDiff(playedEnd, mover);
  if (lost >= 2) { facts.tags.push("loses_material"); facts.material_lost_vs_best = lost; }

  if (after.pv.length) {
    const reply = after.pv[0], to = reply.slice(2, 4);
    const nb = new Chess(afterFen), r = tryMove(nb, reply);
    if (r && r.captured) {
      const victim = r.captured;
      facts.opponent_reply_captures = `${PIECE_NAME[victim]} on ${to}`;
      if (PIECE_VALUE[victim] >= 3 && lost >= 2) facts.tags.push("hung_piece");
    }
    if (r) {
      const forks = forkedTargets(nb, to);
      if (forks.length) facts.opponent_reply_attacks = forks;
      if (forks.length >= 2) facts.tags.push("allowed_fork");
      if (nb.inCheck()) facts.tags.push("reply_is_check");
    }
  }
  if (after.mateWhite != null && after.mateWhite * sign < 0) { facts.tags.push("allowed_mate"); facts.mate_in = Math.abs(after.mateWhite); }

  if (before.pv.length) {
    const gain = materialDiff(bestEnd, mover) - materialDiff(baseline, mover);
    if (gain >= 2) { facts.tags.push("missed_material_win"); facts.material_missed = gain; }
    if (before.mateWhite != null && before.mateWhite * sign > 0) { facts.tags.push("missed_mate"); facts.mate_in = before.mateWhite * sign; }
    const probe = new Chess(beforeFen), b = tryMove(probe, before.pv[0]);
    if (b && probe.inCheck()) facts.tags.push("best_was_check");
    if (b && b.captured) facts.tags.push("best_was_capture");
  }

  const to = moveUci.slice(2, 4), moved = afterCh.get(to), opp = mover === "w" ? "b" : "w";
  if (moved && afterCh.isAttacked(to, opp) && !afterCh.isAttacked(to, mover) && PIECE_VALUE[moved.type] >= 3) facts.tags.push("moved_piece_undefended");
  return facts;
}
