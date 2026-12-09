"""Deterministic statistics across many analysed games (no AI here).
Claude later turns these numbers into a training plan."""
from __future__ import annotations

from collections import Counter, defaultdict

TAG_LABELS = {
    "hung_piece": "Left a piece where it could be taken for free",
    "loses_material": "Move lost material",
    "allowed_fork": "Allowed a fork",
    "allowed_mate": "Allowed a checkmate",
    "missed_material_win": "Missed a chance to win material",
    "missed_mate": "Missed a checkmate",
    "moved_piece_undefended": "Moved a piece to an undefended, attacked square",
}


def _initial_seconds(tc: str | None) -> float | None:
    try:
        return float(tc.split("+")[0]) if tc and tc not in ("-", "?") else None
    except ValueError:
        return None


def aggregate(analyses: list[dict]) -> dict:
    n = len(analyses)
    results = Counter()
    by_color = defaultdict(list)
    by_opening = defaultdict(lambda: {"games": 0, "points": 0.0, "accuracy": []})
    errors_by_phase = Counter()
    moves_by_phase = Counter()
    tags = Counter()
    time_trouble_errors = 0
    errors_total = 0
    first_blunder_moves = []

    for a in analyses:
        me = a["player_color"]
        res = a["headers"].get("result", "*")
        pts = {"1-0": 1.0, "0-1": 0.0, "1/2-1/2": 0.5}.get(res)
        if pts is not None and me == "black":
            pts = 1 - pts
        outcome = {1.0: "win", 0.0: "loss", 0.5: "draw"}.get(pts, "unknown")
        results[outcome] += 1
        acc = a["summary"][me]["accuracy"]
        by_color[me].append((acc, pts))
        op = a["headers"].get("opening") or a["headers"].get("eco") or "Unknown opening"
        op = " ".join(op.split()[:4])
        by_opening[op]["games"] += 1
        by_opening[op]["points"] += pts or 0
        by_opening[op]["accuracy"].append(acc)

        initial = _initial_seconds(a["headers"].get("time_control"))
        first_blunder = None
        for m in a["moves"]:
            if m["color"] != me:
                continue
            moves_by_phase[m["phase"]] += 1
            if m["label"] in ("mistake", "blunder"):
                errors_total += 1
                errors_by_phase[m["phase"]] += 1
                for t in m.get("facts", {}).get("tags", []):
                    if t in TAG_LABELS:
                        tags[t] += 1
                if m["clock"] is not None and (m["clock"] < 60 or (initial and m["clock"] < 0.1 * initial)):
                    time_trouble_errors += 1
                if m["label"] == "blunder" and first_blunder is None:
                    first_blunder = m["move_number"]
        if first_blunder:
            first_blunder_moves.append(first_blunder)

    # how often a mistake/blunder came after very little thought
    quick_errors = sum(1 for a in analyses for m in a["moves"]
                       if m["color"] == a["player_color"] and m["label"] in ("mistake", "blunder")
                       and m["time_spent"] is not None and m["time_spent"] < 5)
    timed_errors = sum(1 for a in analyses for m in a["moves"]
                       if m["color"] == a["player_color"] and m["label"] in ("mistake", "blunder")
                       and m["time_spent"] is not None)

    def color_line(c):
        rows = by_color.get(c, [])
        if not rows:
            return None
        pts = [p for _, p in rows if p is not None]
        return {"games": len(rows), "avg_accuracy": round(sum(a for a, _ in rows) / len(rows), 1),
                "score_pct": round(100 * sum(pts) / len(pts)) if pts else None}

    return {
        "games": n,
        "results": dict(results),
        "as_white": color_line("white"),
        "as_black": color_line("black"),
        "mistakes_and_blunders": errors_total,
        "per_game": round(errors_total / n, 1) if n else 0,
        "errors_by_phase": {p: {"errors": errors_by_phase[p], "moves": moves_by_phase[p]}
                            for p in ("opening", "middlegame", "endgame") if moves_by_phase[p]},
        "error_types": [{"tag": t, "label": TAG_LABELS[t], "count": c} for t, c in tags.most_common()],
        "time_trouble_errors": time_trouble_errors,
        "quick_errors": {"under_5s": quick_errors, "of_timed": timed_errors},
        "avg_first_blunder_move": round(sum(first_blunder_moves) / len(first_blunder_moves), 1) if first_blunder_moves else None,
        "openings": sorted(
            [{"opening": k, "games": v["games"], "score_pct": round(100 * v["points"] / v["games"]),
              "avg_accuracy": round(sum(v["accuracy"]) / len(v["accuracy"]), 1)} for k, v in by_opening.items()],
            key=lambda r: -r["games"])[:8],
    }
