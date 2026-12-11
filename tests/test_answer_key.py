"""The Python analysis must meet tests/golden/answer_key.json — the same expectations the browser
version is checked against (web/tests/engine.test.js), so the two can't drift apart."""
import json
from pathlib import Path

import pytest

from app.engine import Engine, analyse_game, split_pgn

ROOT = Path(__file__).parent.parent
KEY = json.loads((ROOT / "tests" / "golden" / "answer_key.json").read_text())


@pytest.fixture(scope="module")
def engine():
    eng = Engine()
    yield eng
    eng.close()


@pytest.mark.parametrize("spec", KEY["games"], ids=[g["name"] for g in KEY["games"]])
def test_answer_key(engine, spec):
    game = split_pgn((ROOT / spec["file"]).read_text())[spec["index"]]
    a = analyse_game(engine, game, depth=14, username=spec["username"])
    assert a["player_color"] == spec["player_color"]
    for side, want in spec.get("summary", {}).items():
        for k, v in want.items():
            assert a["summary"][side][k] == v, f"{side} {k}"
    for e in spec["moves"]:
        m = a["moves"][e["ply"] - 1]
        tags = m.get("facts", {}).get("tags", [])
        where = f"ply {e['ply']}"
        assert m["san"] == e["san"], where
        if "eval_after" in e:
            assert m["eval_after"] == e["eval_after"], where
        if "label_in" in e:
            assert m["label"] in e["label_in"], f"{where}: {m['label']}"
        if "time_spent" in e:
            assert m["time_spent"] == e["time_spent"], where
        if "refutation" in e:
            assert m["facts"]["refutation"] == e["refutation"], where
        for t in e.get("tags_include", []):
            assert t in tags, f"{where} missing {t}"
        for k, v in e.get("fact_contains", {}).items():
            assert v in m.get("facts", {}).get(k, []), f"{where} {k}"
        cond = e.get("if_label", {}).get(m["label"])
        if cond:
            assert all(t in tags for t in cond.get("tags_include", [])), where
            assert not any(t in tags for t in cond.get("tags_exclude", [])), where
