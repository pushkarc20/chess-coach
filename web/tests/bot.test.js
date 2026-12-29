// The practice bot: strength settings and how it picks among Stockfish's candidate moves.
import { test } from "node:test";
import assert from "node:assert/strict";
import { botSettings, chooseMove, candWin, nearestRating, BOT_RATINGS } from "../js/bot.js";

// A deterministic random number generator, so the tests don't flake.
const seeded = (seed = 1) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// Best move, a slightly worse one, and a blunder (scores from the side to move's view).
const cands = [{ uci: "e2e4", cp: 60 }, { uci: "d2d4", cp: 20 }, { uci: "f2f3", cp: -400 }];
const pickRate = (rating, uci, n = 4000) => {
  const rng = seeded(7); let k = 0;
  for (let i = 0; i < n; i++) if (chooseMove(cands, rating, rng) === uci) k++;
  return k / n;
};

test("stronger settings at higher ratings", () => {
  const lo = botSettings(600), mid = botSettings(1200), hi = botSettings(2400);
  assert.ok(lo.depth < mid.depth && mid.depth < hi.depth);
  assert.ok(lo.temperature > mid.temperature && mid.temperature > hi.temperature);
  assert.ok(lo.multipv >= mid.multipv && mid.multipv >= hi.multipv && hi.multipv >= 2);
  assert.deepEqual(botSettings(100), botSettings(600), "clamped at the bottom");
  assert.deepEqual(botSettings(3000), botSettings(2400), "clamped at the top");
  assert.deepEqual(botSettings(null), botSettings(1200), "1200 when the rating is unknown");
});

test("a strong bot almost always plays the best move; a weak one sometimes blunders", () => {
  assert.ok(pickRate(2400, "e2e4") > 0.9);
  assert.ok(pickRate(2400, "f2f3") < 0.001);
  const weakBest = pickRate(600, "e2e4"), weakBlunder = pickRate(600, "f2f3");
  assert.ok(weakBest > 0.3 && weakBest < 0.9, `600 plays the best move often but not always (${weakBest})`);
  assert.ok(weakBlunder > 0.001 && weakBlunder < 0.15, `600 blunders now and then (${weakBlunder})`);
  assert.ok(pickRate(1000, "f2f3") < weakBlunder, "1000 blunders less than 600");
});

test("mate in one is never missed from 1000 up; edge cases", () => {
  const withMate = [{ uci: "a1a2", cp: 900 }, { uci: "h5f7", mate: 1 }];
  const rng = seeded(3);
  for (let i = 0; i < 200; i++) assert.equal(chooseMove(withMate, 1000, rng), "h5f7");
  assert.equal(chooseMove([], 1200), null);
  assert.equal(chooseMove([{ uci: "e7e5", cp: 0 }], 600), "e7e5", "one legal move");
  assert.equal(candWin({ mate: -2 }), 0); assert.equal(candWin({ mate: 3 }), 100); assert.equal(candWin({ cp: 0 }), 50);
});

test("ratings round to the bot ladder", () => {
  assert.equal(nearestRating(1050), 1000); assert.equal(nearestRating(1110), 1200);
  assert.equal(nearestRating(3100), 2400); assert.equal(nearestRating(null), null);
  assert.ok(BOT_RATINGS.includes(nearestRating(777)));
});
