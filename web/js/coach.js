// The coaching layer in the browser: Claude explains engine facts at the player's rating.
// The visitor supplies their own Anthropic API key; it is sent only to api.anthropic.com.
// Without a key, a plain template ("demo mode") is shown. Prompts match app/coach.py.

export const MODELS = { "claude-sonnet-5-5": "Claude Sonnet (best explanations)", "claude-haiku-5-5": "Claude Haiku (cheaper, faster)" };

export function levelGuide(rating) {
  const r = rating || 1000;
  if (r < 800) return "a beginner (under 800). Use very plain words, no notation-heavy lines, one idea per moment. "
    + "Focus on not leaving pieces undefended and spotting checks.";
  if (r < 1400) return `an improving club player (about ${r}). Plain language, at most one short line of moves per moment. `
    + "Focus on blunder-checking (checks, captures, threats), loose pieces, forks/pins, and basic opening principles. "
    + "Avoid deep positional concepts and long engine variations.";
  if (r < 1800) return `an intermediate player (about ${r}). You may mention plans, pawn structure and short concrete lines.`;
  return `an advanced player (about ${r}). Be concise and concrete; deeper lines and positional nuance are fine.`;
}

export const SYSTEM = `You are a warm, honest chess coach reviewing a student's game.
You are given ENGINE FACTS computed by Stockfish. Treat them as ground truth.
Rules:
- Never invent moves, lines, or evaluations. Only use moves that appear in the facts (best_line, refutation, best move).
- Do not try to calculate variations yourself; explain the idea behind the engine's lines.
- Explain *why* a move was bad in human terms (what it allowed, what it ignored), then the thinking habit that would have prevented it.
- Pitch everything at the student's level. Short sentences. No jargon unless you explain it.
- Evaluations like +1.5 mean White is better by about a pawn and a half; M2 means a forced mate in 2.
- Be encouraging but don't sugar-coat. Mention good things only if they are real.
Answer only with JSON matching the requested schema.`;

const str = description => description ? { type: "string", description } : { type: "string" };
export const GAME_SCHEMA = { type: "object", properties: {
  headline: str("One sentence: the single most important lesson from this game."),
  story: str("2-3 sentences on how the game went, from the student's side."),
  moments: { type: "array", items: { type: "object", properties: {
    ply: { type: "integer" }, title: str("3-6 words, e.g. 'The knight was left loose'"),
    what_happened: str("What the move allowed or missed, 1-3 sentences."), better: str("The better move and its idea, 1-2 sentences."),
    habit: str("A short thinking habit that prevents this mistake.") } } },
  opponent_gifts: { type: "array", description: "Opponent mistakes the student could have punished, if any.",
    items: { type: "object", properties: { ply: { type: "integer" }, note: str() } } },
  practice: { type: "array", items: str(), description: "2-3 specific things to practise." } } };
// The improvement plan across many games: exactly three ideas, each tied to evidence from the games.
export const PATTERN_SCHEMA = { type: "object", properties: {
  headline: str("One sentence: the single change that would save the student the most points."),
  confidence: str("One sentence on how much to trust this plan given how many games it is based on."),
  ideas: { type: "array", description: "Exactly 3 improvement ideas, most valuable first.", items: { type: "object", properties: {
    title: str("3-7 words, e.g. 'Check for loose pieces before moving'"),
    evidence: str("Why: cite the numbers from the statistics that show this."),
    practice: str("What to do this week to improve it: concrete and doable."),
    watch_for: str("What to look for in the next games to know it is working.") } } },
  strengths: { type: "array", items: str(), description: "1-3 real strengths shown by the numbers, if any." } } };

// Structured outputs need additionalProperties: false and every property required, on every object.
export function strict(schema) {
  const s = structuredClone(schema);
  (function walk(o) {
    if (o.type === "object") { o.additionalProperties = false; o.required = Object.keys(o.properties || {}); Object.values(o.properties || {}).forEach(walk); }
    else if (o.type === "array" && o.items) walk(o.items);
  })(s);
  return s;
}

function momentPayload(m) {
  const f = m.facts || {};
  const { best_line, refutation, eval_before, eval_after, ...rest } = f;
  return { ply: m.ply, move: `${m.move_number}${m.color === "white" ? "." : "..."} ${m.san}`, label: m.label, phase: m.phase,
    best_move: m.best_san, eval_before, eval_after, best_line: (best_line || []).join(" "),
    opponent_best_reply_line: (refutation || []).join(" "), ...rest, fen_before: m.fen_before,
    clock_left_s: m.clock, time_spent_s: m.time_spent };
}

export function buildGamePrompt(a, rating) {
  const byPly = Object.fromEntries(a.moves.map(m => [m.ply, m]));
  const movesText = a.moves.map(m => (m.color === "white" ? `${m.move_number}. ` : "") + m.san).join(" ");
  const data = { student_plays: a.player_color, game: a.headers, moves: movesText, accuracy: a.summary,
    student_key_moments: a.key_moments.map(p => momentPayload(byPly[p])),
    opponent_mistakes: a.missed_chances.map(p => momentPayload(byPly[p])) };
  return `The student is ${levelGuide(rating)}\n\nENGINE FACTS (JSON):\n${JSON.stringify(data, null, 1)}\n\n`
    + "Write the review. Cover every student key moment (most important first is fine). If there are no key moments, say what went well.";
}

export function buildPatternPrompt(stats, rating) {
  return `The student is ${levelGuide(rating)}\n\nSTATISTICS ACROSS THEIR RECENT GAMES (JSON, computed by Stockfish analysis):\n`
    + `${JSON.stringify(stats, null, 1)}\n\nWrite an improvement plan with exactly 3 ideas, ranked by how many points each would save. `
    + "Each idea must rest on numbers that appear above; never invent statistics. The `clock` section shows how they use their time "
    + "(think time, error rate by think time, time trouble); use time management only if those numbers show a problem. "
    + `This plan is based on ${stats.games} game${stats.games === 1 ? "" : "s"}: with fewer than 5 games, say plainly in \`confidence\` that the evidence is thin `
    + "and frame the ideas as things to test, not conclusions.";
}

export async function callClaude({ apiKey, model, schema, prompt, maxTokens = 6000, fetchImpl = fetch }) {
  let r;
  try {
    r = await fetchImpl("https://api.anthropic.com/v1/messages", { method: "POST", headers: {
      "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json",
      "anthropic-dangerous-direct-browser-access": "true" },  // the key belongs to the visitor and stays in their browser
      body: JSON.stringify({ model, max_tokens: maxTokens, system: SYSTEM, messages: [{ role: "user", content: prompt }],
        output_config: { format: { type: "json_schema", schema: strict(schema) } } }) });
  } catch { throw new Error("Couldn't reach Anthropic. Check your connection."); }
  const body = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error("Anthropic didn't accept that API key. Check it in the Claude Console.");
  if (!r.ok) throw new Error(`Coach unavailable: ${body.error?.message || `HTTP ${r.status}`}`);
  if (body.stop_reason === "max_tokens") throw new Error("The review was cut off. Try again.");
  if (body.stop_reason === "refusal") throw new Error("The model declined to write this review.");
  const text = (body.content || []).find(b => b.type === "text")?.text;
  if (!text) throw new Error("The coach did not return a review.");
  const out = JSON.parse(text);
  out._usage = { input_tokens: body.usage?.input_tokens, output_tokens: body.usage?.output_tokens, model };
  return out;
}

// The free coach: the relay (worker/) builds the prompt from these engine facts and calls Claude
// with a capped key that lives in Cloudflare. payload = { analysis } or { stats }.
export async function callRelay({ url, kind, payload, rating, fetchImpl = fetch }) {
  let r;
  try { r = await fetchImpl(`${url}/review`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind, rating, ...payload }) }); }
  catch { throw new Error("Couldn't reach the free coach. Check your connection and try again."); }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(body.error || `The free coach is unavailable right now (HTTP ${r.status}).`); e.left = body.left; throw e; }
  return { review: { ...body.review, _free: true }, left: body.left };
}

export async function relayStatus(url, fetchImpl = fetch) {
  try { const r = await fetchImpl(`${url}/status`); return r.ok ? (await r.json()).left : null; } catch { return null; }
}

// ---------- demo mode (no key): plain templates from the engine facts ----------
export const TAG_TEXT = { allowed_mate: "This allowed a forced checkmate.", hung_piece: "This left a piece where it could simply be taken.",
  allowed_fork: "This allowed a fork (one piece attacking two of yours).", loses_material: "This loses material by force.",
  missed_mate: "You had a forced checkmate here.", missed_material_win: "You had a way to win material here." };

export function demoReview(a) {
  const byPly = Object.fromEntries(a.moves.map(m => [m.ply, m]));
  const s = a.summary[a.player_color];
  return {
    headline: `Demo mode — add your Anthropic API key for real coaching. You made ${s.blunders} blunder(s) and ${s.mistakes} mistake(s).`,
    story: `Your accuracy was ${s.accuracy}%.`,
    moments: a.key_moments.map(p => { const m = byPly[p], f = m.facts || {}, reply = f.refutation || [];
      return { ply: p, title: m.label[0].toUpperCase() + m.label.slice(1),
        what_happened: ((f.tags || []).map(t => TAG_TEXT[t]).filter(Boolean).join(" ") || "This made your position worse.")
          + (reply.length ? ` The opponent's best answer starts ${reply.slice(0, 3).join(" ")}.` : ""),
        better: `${m.best_san} was stronger` + ((f.best_line || []).length ? ` (line: ${f.best_line.slice(0, 4).join(" ")}).` : "."),
        habit: "Before moving, check: what are my opponent's checks, captures and threats after this move?" }; }),
    opponent_gifts: a.missed_chances.map(p => ({ ply: p, note: byPly[p + 1] ? `Your opponent erred here; ${byPly[p + 1].san} was played, best was ${byPly[p + 1].best_san}.` : "Your opponent erred here." })),
    practice: ["Blunder-check every move: checks, captures, threats.", "Do 10 tactics puzzles a day."], _demo: true,
  };
}

export function demoPatterns(stats) {
  return { headline: "Demo mode — a simple summary. Claude writes a real plan with the free coach or your own key.",
    confidence: `Based on ${stats.games} games.`,
    ideas: stats.error_types.slice(0, 3).map(e => ({ title: e.label, evidence: `${e.count} times in ${stats.games} games.`,
      practice: "Practise this theme in puzzles.", watch_for: "Whether it happens less often in your next games." })),
    strengths: [], _demo: true };
}

// Older reports (before the plan format) listed `patterns` + `weekly_plan`; show them as ideas.
export function asPlan(r) {
  if (!r || r.ideas) return r;
  return { ...r, ideas: (r.patterns || []).map(p => ({ title: p.title, evidence: p.evidence, practice: p.fix, watch_for: "" })),
    practice_list: r.weekly_plan || [] };
}
