"""Chess-correctness tests: known games must be labelled the way a human coach would expect.
Run with:  pytest -q
"""
from pathlib import Path

import pytest

from app.coach import build_game_prompt, demo_review
from app.engine import Engine, analyse_game, split_pgn
from app.patterns import aggregate

SAMPLES = (Path(__file__).parent.parent / "sample_games" / "samples.pgn").read_text()


@pytest.fixture(scope="module")
def analyses():
    eng = Engine()
    out = [analyse_game(eng, g, depth=14, username="demo_player") for g in split_pgn(SAMPLES)]
    eng.close()
    return out


def move(a, ply):
    return a["moves"][ply - 1]


def test_opera_game_morphy_is_clean_and_black_allows_mate(analyses):
    opera = analyses[0]
    assert opera["summary"]["white"]["blunders"] == 0
    m = move(opera, 30)  # 15...Nxd7
    assert m["san"] == "Nxd7" and m["eval_after"] == "M2"  # Qb8+! Nxb8 Rd8# is forced
    # Engine versions disagree on whether Black was already lost before this move:
    # Stockfish 16 (depth 14-20) calls it a blunder, Stockfish 17.1 sees mate either way and calls it best.
    assert m["label"] in ("blunder", "best")
    if m["label"] == "blunder":
        assert "allowed_mate" in m["facts"]["tags"]
        # recapturing is not "winning material"
        assert "missed_material_win" not in m["facts"]["tags"]


def test_blackburne_trap_victim(analyses):
    trap = analyses[1]
    assert trap["player_color"] == "white"
    assert move(trap, 9)["san"] == "Nxf7" and move(trap, 9)["label"] == "blunder"
    assert "rook on h1" in move(trap, 9)["facts"]["opponent_reply_attacks"]  # Qxg2 hits the rook
    assert move(trap, 13)["label"] == "blunder" and "allowed_mate" in move(trap, 13)["facts"]["tags"]
    assert move(trap, 9)["time_spent"] == 35.0  # parsed from [%clk]


def test_scholars_mate(analyses):
    g = analyses[2]
    m = move(g, 6)  # 3...Nf6??
    assert m["label"] == "blunder" and m["facts"]["refutation"] == ["Qxf7#"]
    assert g["moves"][-1]["eval_after"] == "#"


def test_patterns_and_prompt(analyses):
    stats = aggregate(analyses)
    assert stats["games"] == 3 and stats["results"]["loss"] == 1
    prompt = build_game_prompt(analyses[1], 1050)
    assert "Nxf7" in prompt and "improving club player" in prompt
    assert len(demo_review(analyses[1])["moments"]) == len(analyses[1]["key_moments"])


def test_bad_pgn_rejected():
    with pytest.raises(ValueError):
        split_pgn("")
