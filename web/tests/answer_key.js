// Checks one analysis against tests/golden/answer_key.json (shared with the Python tests).
import assert from "node:assert/strict";

export function checkAnswerKey(spec, a) {
  const at = `${spec.name}:`;
  assert.equal(a.player_color, spec.player_color, `${at} player colour`);
  for (const [side, want] of Object.entries(spec.summary || {}))
    for (const [k, v] of Object.entries(want)) assert.equal(a.summary[side][k], v, `${at} ${side} ${k}`);
  for (const e of spec.moves) {
    const m = a.moves[e.ply - 1], where = `${at} ply ${e.ply}`;
    const tags = m.facts?.tags || [];
    assert.equal(m.san, e.san, `${where} move`);
    if (e.eval_after) assert.equal(m.eval_after, e.eval_after, `${where} eval`);
    if (e.label_in) assert.ok(e.label_in.includes(m.label), `${where} label ${m.label} not in ${e.label_in}`);
    if (e.time_spent != null) assert.equal(m.time_spent, e.time_spent, `${where} time spent`);
    if (e.refutation) assert.deepEqual(m.facts.refutation, e.refutation, `${where} refutation`);
    for (const t of e.tags_include || []) assert.ok(tags.includes(t), `${where} missing tag ${t}`);
    for (const [k, v] of Object.entries(e.fact_contains || {})) assert.ok((m.facts?.[k] || []).includes(v), `${where} ${k} lacks ${v}`);
    const cond = e.if_label?.[m.label];
    if (cond) {
      for (const t of cond.tags_include || []) assert.ok(tags.includes(t), `${where} missing tag ${t}`);
      for (const t of cond.tags_exclude || []) assert.ok(!tags.includes(t), `${where} unexpected tag ${t}`);
    }
  }
}
