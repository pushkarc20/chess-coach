"""Puzzles from your own mistakes: same results as web/js/practice.js on the shared sample games."""
import json
from pathlib import Path

from app.practice import build_puzzles, grade, hint_for

SAMPLES = json.loads((Path(__file__).parent.parent / "web" / "samples" / "samples.json").read_text())


def test_puzzles_are_own_mistakes_worst_first():
    ps = build_puzzles(SAMPLES["analyses"])
    assert ps
    for p in ps:
        a = SAMPLES["analyses"][p["game"]]
        m = a["moves"][p["ply"] - 1]
        assert m["color"] == a["player_color"] and m["label"] in ("mistake", "blunder")
        assert p["fen"] == m["fen_before"] and p["best_uci"] != p["played_uci"]
        assert p["best_san"] not in p["hint"]
    assert [p["win_loss"] for p in ps] == sorted((p["win_loss"] for p in ps), reverse=True)


def test_grading():
    p = {"best_uci": "f3d4", "played_uci": "f3e5"}
    assert grade(p, "f3d4")["verdict"] == "best"
    assert grade(p, "f3e5")["verdict"] == "played"
    assert grade(p, "a2a3")["verdict"] == "needs_eval"
    assert grade(p, "a2a3", 60, 57)["verdict"] == "good"
    assert grade(p, "a2a3", 60, 55)["verdict"] == "miss"


def test_hints():
    assert "mate in 2" in hint_for({"tags": ["missed_mate"], "mate_in": 2})
    assert "capture" in hint_for({"tags": ["best_was_capture"]})
    assert "threaten" in hint_for(None)
