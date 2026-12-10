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
    """Starting clock in seconds from a PGN TimeControl like "600" or "180+2".
    Daily games ("1/86400") and unknown values return None."""
    try:
        return float(tc.split("+")[0]) if tc and tc not in ("-", "?") and "/" not in tc else None
    except ValueError:
        return None


THINK_BUCKETS = [("under 5s", 0, 5), ("5-20s", 5, 20), ("over 20s", 20, float("inf"))]


def time_trouble_line(initial: float) -> float:
    """Seconds left below which a player is 'in time trouble': 10% of the clock, at least 30s."""
    return max(30.0, 0.1 * initial)


def clock_stats(analyses: list[dict]) -> dict | None:
    """How the player uses their clock (live games with clock data only; daily games are skipped).
    Everything is counted from the player's own moves."""
    games = 0
    think = {"opening": [], "middlegame": [], "endgame": []}
    buckets = {label: {"moves": 0, "errors": 0} for label, _, _ in THINK_BUCKETS}
    tt = {"games_reached": 0, "moves": 0, "errors": 0}
    lost_on_time = 0
    for a in analyses:
        initial = _initial_seconds(a["headers"].get("time_control"))
        mine = [m for m in a["moves"] if m["color"] == a["player_color"]]
        if not initial or not any(m["clock"] is not None for m in mine):
            continue
        games += 1
        line, reached = time_trouble_line(initial), False
        for m in mine:
            err = m["label"] in ("mistake", "blunder")
            if m["time_spent"] is not None:
                think[m["phase"]].append(m["time_spent"])
                for label, lo, hi in THINK_BUCKETS:
                    if lo <= m["time_spent"] < hi:
                        buckets[label]["moves"] += 1
                        buckets[label]["errors"] += err
            if m["clock"] is not None and m["clock"] < line:
                reached = True
                tt["moves"] += 1
                tt["errors"] += err
        tt["games_reached"] += reached
        term = (a["headers"].get("termination") or "").lower()
        if ("on time" in term or "time forfeit" in term) and _points(a) == 0.0:  # chess.com / Lichess wording
            lost_on_time += 1
    if not games:
        return None
    return {
        "timed_games": games,
        "avg_think_s_by_phase": {p: round(sum(v) / len(v), 1) for p, v in think.items() if v},
        "error_rate_by_think_time": [
            {"bucket": label, "moves": b["moves"], "errors": b["errors"],
             "error_pct": round(100 * b["errors"] / b["moves"], 1) if b["moves"] else None}
            for label, b in buckets.items()],
        "time_trouble": {**tt, "definition": "under 10% of starting time (min 30s)",
                         "error_pct": round(100 * tt["errors"] / tt["moves"], 1) if tt["moves"] else None},
        "lost_on_time": lost_on_time,
    }


def _points(a: dict) -> float | None:
    pts = {"1-0": 1.0, "0-1": 0.0, "1/2-1/2": 0.5}.get(a["headers"].get("result", "*"))
    if pts is not None and a["player_color"] == "black":
        pts = 1 - pts
    return pts


def aggregate(analyses: list[dict]) -> dict:
    n = len(analyses)
    results = Counter()
    by_color = defaultdict(list)
    by_opening = defaultdict(lambda: {"games": 0, "points": 0.0, "accuracy": []})
    errors_by_phase = Counter()
    moves_by_phase = Counter()
    tags = Counter()
    errors_total = 0
    first_blunder_moves = []

    for a in analyses:
        me = a["player_color"]
        pts = _points(a)
        outcome = {1.0: "win", 0.0: "loss", 0.5: "draw"}.get(pts, "unknown")
        results[outcome] += 1
        acc = a["summary"][me]["accuracy"]
        by_color[me].append((acc, pts))
        op = a["headers"].get("opening") or a["headers"].get("eco") or "Unknown opening"
        op = " ".join(op.split()[:4])
        by_opening[op]["games"] += 1
        by_opening[op]["points"] += pts or 0
        by_opening[op]["accuracy"].append(acc)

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
                if m["label"] == "blunder" and first_blunder is None:
                    first_blunder = m["move_number"]
        if first_blunder:
            first_blunder_moves.append(first_blunder)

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
        "clock": clock_stats(analyses),
        "avg_first_blunder_move": round(sum(first_blunder_moves) / len(first_blunder_moves), 1) if first_blunder_moves else None,
        "openings": sorted(
            [{"opening": k, "games": v["games"], "score_pct": round(100 * v["points"] / v["games"]),
              "avg_accuracy": round(sum(v["accuracy"]) / len(v["accuracy"]), 1)} for k, v in by_opening.items()],
            key=lambda r: -r["games"])[:8],
    }
