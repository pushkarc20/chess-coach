// Free coach relay (Cloudflare Worker).
// Visitors without their own Anthropic key send the ENGINE FACTS of a game (or pattern statistics);
// the relay checks and trims every field, builds the prompt itself with the site's own prompt code,
// and calls Claude with a key that lives only in Cloudflare. It never forwards free text, so it
// can't be used as a general-purpose Claude. Usage is capped per visitor and per day; visitors are
// counted by a one-way hash of their IP address and the date, kept for two days.
import { GAME_SCHEMA, PATTERN_SCHEMA, buildGamePrompt, buildPatternPrompt, callClaude } from "../../web/js/coach.js";

const LABELS = ["best", "good", "inaccuracy", "mistake", "blunder"];
const PHASES = ["opening", "middlegame", "endgame"];
const TAGS = ["hung_piece", "loses_material", "allowed_fork", "allowed_mate", "missed_material_win", "missed_mate",
  "moved_piece_undefended", "reply_is_check", "best_was_check", "best_was_capture"];
const HEADER_KEYS = ["white", "black", "white_elo", "black_elo", "result", "date", "time_control", "termination", "eco", "opening"];

// ---------- input checking: keep only known fields, of known types, with length limits ----------
const str = (v, n = 80) => (typeof v === "string" || typeof v === "number") ? String(v).slice(0, n) : null;
const num = v => (typeof v === "number" && Number.isFinite(v)) ? v : null;
const int = v => Number.isInteger(v) ? v : null;
const oneOf = (v, list) => list.includes(v) ? v : null;
const strs = (v, n, max) => Array.isArray(v) ? v.slice(0, max).map(x => str(x, n)).filter(Boolean) : [];

function cleanFacts(f) {
  if (!f || typeof f !== "object") return undefined;
  const out = { eval_before: str(f.eval_before, 8), eval_after: str(f.eval_after, 8), best_line: strs(f.best_line, 10, 6),
    refutation: strs(f.refutation, 10, 6), tags: strs(f.tags, 30, 10).filter(t => TAGS.includes(t)) };
  for (const k of ["material_lost_vs_best", "material_missed", "mate_in"]) if (num(f[k]) != null) out[k] = num(f[k]);
  if (str(f.opponent_reply_captures, 40)) out.opponent_reply_captures = str(f.opponent_reply_captures, 40);
  if (Array.isArray(f.opponent_reply_attacks)) out.opponent_reply_attacks = strs(f.opponent_reply_attacks, 40, 6);
  return out;
}

export function cleanAnalysis(a) {
  if (!a || typeof a !== "object" || !Array.isArray(a.moves) || a.moves.length > 600) throw new Error("bad analysis");
  const pick = (list, max) => (Array.isArray(list) ? list : []).map(int).filter(p => p != null && p >= 1 && p <= a.moves.length).slice(0, max);
  const key = pick(a.key_moments, 6), gifts = pick(a.missed_chances, 3), wanted = new Set([...key, ...gifts]);
  const moves = a.moves.map((m, i) => {
    const clean = { ply: i + 1, color: oneOf(m?.color, ["white", "black"]) || (i % 2 ? "black" : "white"),
      move_number: int(m?.move_number) ?? Math.floor(i / 2) + 1, san: str(m?.san, 10) || "?" };
    if (wanted.has(i + 1)) Object.assign(clean, { label: oneOf(m.label, LABELS) || "good", phase: oneOf(m.phase, PHASES) || "middlegame",
      best_san: str(m.best_san, 10), fen_before: str(m.fen_before, 100), clock: num(m.clock), time_spent: num(m.time_spent),
      facts: cleanFacts(m.facts) });
    return clean;
  });
  const side = s => ({ accuracy: num(s?.accuracy), inaccuracies: int(s?.inaccuracies), mistakes: int(s?.mistakes), blunders: int(s?.blunders) });
  return { headers: Object.fromEntries(HEADER_KEYS.map(k => [k, str(a.headers?.[k], 80)]).filter(([, v]) => v)),
    player_color: oneOf(a.player_color, ["white", "black"]) || "white", moves,
    summary: { white: side(a.summary?.white), black: side(a.summary?.black) }, key_moments: key, missed_chances: gifts };
}

// Pattern statistics: numbers and short strings only, shallow, small.
export function cleanStats(v, depth = 0) {
  if (depth > 4) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") return v.slice(0, 80);
  if (typeof v === "boolean" || v == null) return v ?? null;
  if (Array.isArray(v)) return v.slice(0, 12).map(x => cleanStats(x, depth + 1));
  if (typeof v === "object") return Object.fromEntries(Object.entries(v).slice(0, 20).map(([k, x]) => [k.slice(0, 40), cleanStats(x, depth + 1)]));
  return null;
}

// ---------- caps ----------
async function visitorId(request) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const data = new TextEncoder().encode(`${ip}|${today()}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].slice(0, 12).map(b => b.toString(16).padStart(2, "0")).join("");
}
const today = () => new Date().toISOString().slice(0, 10);
const TTL = 2 * 24 * 3600;  // counters disappear after two days

async function usage(env, request) {
  const id = await visitorId(request), day = today();
  const [mine, all] = await Promise.all([env.USAGE.get(`v:${day}:${id}`), env.USAGE.get(`t:${day}`)]);
  return { id, day, mine: +(mine || 0), all: +(all || 0), perVisitor: +env.PER_IP_PER_DAY || 3, perDay: +env.PER_DAY || 100 };
}

// ---------- HTTP ----------
function cors(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
  return { ok: allowed.includes(origin), headers: { "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : allowed[0] || "",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "content-type", "Vary": "Origin" } };
}
const json = (body, status, headers) => new Response(JSON.stringify(body), { status, headers: { ...headers, "content-type": "application/json" } });

export default {
  async fetch(request, env) {
    const c = cors(request, env), path = new URL(request.url).pathname;
    if (request.method === "OPTIONS") return new Response(null, { status: c.ok ? 204 : 403, headers: c.headers });
    if (!c.ok) return json({ error: "This relay only serves the Chess Coach site." }, 403, c.headers);
    if (!env.ANTHROPIC_API_KEY || !env.USAGE) return json({ error: "The free coach isn't set up yet." }, 503, c.headers);

    const u = await usage(env, request);
    const left = Math.max(0, Math.min(u.perVisitor - u.mine, u.perDay - u.all));
    if (request.method === "GET" && path === "/status") return json({ left, perVisitor: u.perVisitor }, 200, c.headers);
    if (request.method !== "POST" || path !== "/review") return json({ error: "Not found." }, 404, c.headers);

    if (u.all >= u.perDay) return json({ error: "The free coach has reached today's limit for everyone. Try again tomorrow, or add your own Anthropic key.", left: 0 }, 429, c.headers);
    if (u.mine >= u.perVisitor) return json({ error: `You've used your ${u.perVisitor} free reviews for today. Try again tomorrow, or add your own Anthropic key.`, left: 0 }, 429, c.headers);

    const text = await request.text();
    if (text.length > 400_000) return json({ error: "That request is too large." }, 413, c.headers);
    let body, prompt, schema, maxTokens;
    try {
      body = JSON.parse(text);
      const rating = Math.max(100, Math.min(3200, int(body.rating) ?? 1000));
      if (body.kind === "game") { prompt = buildGamePrompt(cleanAnalysis(body.analysis), rating); schema = GAME_SCHEMA; maxTokens = 6000; }
      else if (body.kind === "patterns") {
        const stats = cleanStats(body.stats);
        if (JSON.stringify(stats).length > 8000) throw new Error("too big");
        prompt = buildPatternPrompt(stats, rating); schema = PATTERN_SCHEMA; maxTokens = 5000;
      } else throw new Error("bad kind");
    } catch { return json({ error: "That request doesn't look like a game analysis." }, 400, c.headers); }

    let review;
    try { review = await callClaude({ apiKey: env.ANTHROPIC_API_KEY, model: env.MODEL || "claude-sonnet-5-5", schema, prompt, maxTokens }); }
    catch (e) { return json({ error: `The free coach couldn't answer right now (${e.message}). Try again in a minute.` }, 502, c.headers); }

    // Count only successful reviews.
    await Promise.all([env.USAGE.put(`v:${u.day}:${u.id}`, String(u.mine + 1), { expirationTtl: TTL }),
      env.USAGE.put(`t:${u.day}`, String(u.all + 1), { expirationTtl: TTL })]);
    return json({ review, left: Math.max(0, left - 1) }, 200, c.headers);
  },
};
