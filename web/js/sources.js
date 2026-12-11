// Fetch a player's recent games straight from the browser. Both sites allow this (checked
// 2026-12-11 from a page on another origin). Requests are made one at a time, as both ask.
// Ports of app/chesscom.py and app/lichess.py; `fetchImpl` is injectable for tests.
import { splitPgn } from "./analysis.js";

export const TIME_CLASSES = ["bullet", "blitz", "rapid", "daily"];          // chess.com
export const LICHESS_PERF = { bullet: ["ultraBullet", "bullet"], blitz: ["blitz"], rapid: ["rapid"],
  classical: ["classical"], daily: ["correspondence"] };
const CC_USER = /^[A-Za-z0-9_-]{3,25}$/, LI_USER = /^[A-Za-z0-9][A-Za-z0-9_-]{1,29}$/;
const MAX_MONTHS = 12;

async function get(url, fetchImpl, site, accept) {
  let r;
  try { r = await fetchImpl(url, { headers: accept ? { Accept: accept } : {} }); }
  catch { throw new Error(`Couldn't reach ${site}. Check your connection and try again.`); }
  if (r.status === 404) throw new Error(`${site} has no player with that username — check the spelling.`);
  if (r.status === 429) throw new Error(`${site} is rate-limiting requests right now. Wait a minute and try again.`);
  if (!r.ok) throw new Error(`${site} returned an error (HTTP ${r.status}).`);
  return r;
}

export async function chesscomGames(username, { count = 20, timeClasses = null, fetchImpl = fetch } = {}) {
  username = (username || "").trim();
  if (!CC_USER.test(username)) throw new Error("That doesn't look like a chess.com username.");
  count = Math.max(1, Math.min(+count || 20, 50));
  const wanted = new Set((timeClasses || TIME_CLASSES).filter(c => TIME_CLASSES.includes(c)));
  if (!wanted.size) throw new Error("Chess.com has no classical time control; its longest are Rapid and Daily.");
  const base = `https://api.chess.com/pub/player/${username.toLowerCase()}/games`;
  const archives = (await (await get(`${base}/archives`, fetchImpl, "Chess.com")).json()).archives || [];
  if (!archives.length) throw new Error(`${username} has no games on chess.com yet.`);
  const picked = [];
  for (const url of archives.slice().reverse().slice(0, MAX_MONTHS)) {   // newest month first, one at a time
    const games = ((await (await get(url, fetchImpl, "Chess.com")).json()).games || [])
      .filter(g => g.rules === "chess" && wanted.has(g.time_class) && g.pgn)
      .sort((a, b) => (b.end_time || 0) - (a.end_time || 0));
    picked.push(...games);
    if (picked.length >= count) break;
  }
  return picked.slice(0, count).map(g => {
    const me = (g.white?.username || "").toLowerCase() === username.toLowerCase() ? "white" : "black";
    return { pgn: g.pgn, url: g.url, time_class: g.time_class, player_color: me, player_rating: g[me]?.rating ?? null, source: "chesscom" };
  });
}

export function lichessTimeClass(tc) {
  if (!tc || tc === "-" || tc === "?") return "daily";
  const [base, inc = "0"] = tc.split("+"), est = +base + 40 * +inc;
  if (!Number.isFinite(est)) return null;
  return est < 180 ? "bullet" : est < 480 ? "blitz" : est < 1500 ? "rapid" : "classical";
}

export function lichessUrl(username, count, timeClasses) {
  const wanted = (timeClasses || Object.keys(LICHESS_PERF)).filter(c => LICHESS_PERF[c]);
  if (!wanted.length) throw new Error("Pick at least one time control.");
  const q = new URLSearchParams({ max: String(count), perfType: wanted.flatMap(c => LICHESS_PERF[c]).join(","),
    clocks: "true", opening: "true", finished: "true", moves: "true", tags: "true" });
  return `https://lichess.org/api/games/user/${encodeURIComponent(username)}?${q}`;
}

export async function lichessGames(username, { count = 20, timeClasses = null, fetchImpl = fetch } = {}) {
  username = (username || "").trim();
  if (!LI_USER.test(username)) throw new Error("That doesn't look like a Lichess username.");
  count = Math.max(1, Math.min(+count || 20, 50));
  const text = await (await get(lichessUrl(username, count, timeClasses), fetchImpl, "Lichess", "application/x-chess-pgn")).text();
  const out = [];
  for (const chunk of text.split(/\n\s*\n(?=\[Event )/)) {
    if (!chunk.trim()) continue;
    let g; try { [g] = splitPgn(chunk); } catch { continue; }
    if ((g.headers.Variant || "Standard") !== "Standard" || !g.moves.length) continue;  // skip variants
    const me = (g.headers.White || "").toLowerCase() === username.toLowerCase() ? "white" : "black";
    const rating = parseInt(g.headers[me === "white" ? "WhiteElo" : "BlackElo"], 10);
    out.push({ pgn: g.pgn, url: g.headers.Site, time_class: lichessTimeClass(g.headers.TimeControl), player_color: me,
      player_rating: Number.isFinite(rating) ? rating : null, source: "lichess" });
  }
  return out.slice(0, count);
}
