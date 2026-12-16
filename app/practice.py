"""Practise your own mistakes: each mistake or blunder becomes a puzzle.

Kept in step with web/js/practice.js. Everything comes from the engine analysis; the model never judges a move.
"""
from __future__ import annotations

from .engine import INACCURACY

ROUND_SIZE = 10
PUZZLE_LABELS = ("mistake", "blunder")


def build_puzzles(analyses: list[dict]) -> list[dict]:
    """Puzzles from analysed games, worst mistakes first."""
    out = []
    for gi, a in enumerate(analyses):
        if not a or a.get("error") or not a.get("moves"):
            continue
        for m in a["moves"]:
            if m["color"] != a["player_color"] or m["label"] not in PUZZLE_LABELS:
                continue
            if not m.get("best_uci") or m["best_uci"] == m["uci"]:
                continue
            out.append({
                "id": f"{gi}:{m['ply']}", "game": gi, "ply": m["ply"], "fen": m["fen_before"], "side": m["color"],
                "move_number": m["move_number"], "played_san": m["san"], "played_uci": m["uci"], "label": m["label"],
                "best_san": m["best_san"], "best_uci": m["best_uci"], "win_loss": m["win_loss"], "phase": m.get("phase"),
                "facts": m.get("facts"), "hint": hint_for(m.get("facts")),
            })
    return sorted(out, key=lambda p: (-p["win_loss"], p["game"], p["ply"]))


def hint_for(facts: dict | None) -> str:
    """A hint that points the way without giving the move. Same wording as the browser."""
    facts = facts or {}
    t = facts.get("tags") or []
    if "missed_mate" in t:
        n = facts.get("mate_in")
        return f"There is a forced checkmate here{f' (mate in {n})' if n else ''}. Start with checks."
    if "missed_material_win" in t:
        return "You can win material here. Look at checks and captures first."
    if "best_was_check" in t:
        return "The best move is a check."
    if "best_was_capture" in t:
        return "The best move is a capture."
    if "allowed_mate" in t:
        return "Your king is in danger. Your move must deal with your opponent's threat."
    if "hung_piece" in t or "moved_piece_undefended" in t:
        return "In the game, a piece ended up undefended. Make sure everything stays protected."
    if "allowed_fork" in t:
        return "In the game, your opponent got a fork. Look at which squares their pieces can reach."
    return "Before choosing, ask: what does my opponent threaten, and what are my checks, captures and threats?"


def grade(puzzle: dict, uci: str, best_win: float | None = None, move_win: float | None = None) -> dict:
    """best | played | needs_eval | good | miss. Win chances are the mover's, after each move, evaluated the same way."""
    if uci == puzzle["best_uci"]:
        return {"verdict": "best", "loss": 0}
    if uci == puzzle["played_uci"]:
        return {"verdict": "played", "loss": None}
    if best_win is None or move_win is None:
        return {"verdict": "needs_eval", "loss": None}
    loss = max(0.0, round(best_win - move_win, 1))
    return {"verdict": "good" if loss < INACCURACY else "miss", "loss": loss}
