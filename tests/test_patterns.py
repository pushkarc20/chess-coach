"""Clock-use statistics on small hand-built games (every number checkable by hand)."""
from app.patterns import aggregate, clock_stats, time_trouble_line


def mv(ply, color, label="good", phase="middlegame", clock=None, spent=None):
    return {"ply": ply, "color": color, "label": label, "phase": phase, "clock": clock,
            "time_spent": spent, "move_number": (ply + 1) // 2}


def game(moves, tc="600", result="0-1", me="white", termination=""):
    return {"player_color": me, "moves": moves,
            "headers": {"time_control": tc, "result": result, "termination": termination},
            "summary": {"white": {"accuracy": 80.0}, "black": {"accuracy": 80.0}}}


def test_time_trouble_line():
    assert time_trouble_line(600) == 60 and time_trouble_line(180) == 30  # 10%, but never under 30s


def test_error_rate_by_think_time_and_time_trouble():
    g = game([
        mv(1, "white", clock=598, spent=2, phase="opening"),
        mv(2, "black", label="blunder", clock=590, spent=3),          # opponent's move: ignored
        mv(3, "white", label="blunder", clock=595, spent=3),          # fast error
        mv(5, "white", clock=500, spent=95),                          # long think
        mv(7, "white", label="mistake", clock=45, spent=10),          # time trouble error (< 60s)
        mv(9, "white", clock=40, spent=5, phase="endgame"),           # time trouble, fine move
    ], termination="opp won on time")
    c = clock_stats([g])
    rows = {r["bucket"]: r for r in c["error_rate_by_think_time"]}
    assert rows["under 5s"] == {"bucket": "under 5s", "moves": 2, "errors": 1, "error_pct": 50.0}
    assert rows["5-20s"]["moves"] == 2 and rows["5-20s"]["errors"] == 1
    assert rows["over 20s"]["moves"] == 1 and rows["over 20s"]["errors"] == 0
    assert c["time_trouble"]["games_reached"] == 1 and c["time_trouble"]["moves"] == 2 and c["time_trouble"]["errors"] == 1
    assert c["avg_think_s_by_phase"] == {"opening": 2.0, "middlegame": 36.0, "endgame": 5.0}
    assert c["lost_on_time"] == 1 and c["timed_games"] == 1


def test_daily_and_clockless_games_are_skipped():
    daily = game([mv(1, "white", clock=80000, spent=4000)], tc="1/86400")
    pasted = game([mv(1, "white")])  # PGN without clock comments
    assert clock_stats([daily, pasted]) is None
    assert aggregate([daily, pasted])["clock"] is None


def test_win_on_time_is_not_lost_on_time():
    g = game([mv(1, "white", clock=5, spent=1)], result="1-0", termination="me won on time")
    assert clock_stats([g])["lost_on_time"] == 0


def test_opening_report_matches_browser_rules():
    import copy
    import json
    from pathlib import Path

    from app.patterns import opening_report

    samples = json.loads((Path(__file__).parent.parent / "web" / "samples" / "samples.json").read_text())
    rep = opening_report(samples["analyses"])
    italian = next(r for r in rep if r["opening"].startswith("Italian"))
    assert italian["losses"] == 1 and italian["earliest_mistake"]["san"] == "Nxe5"
    assert italian["earliest_mistake"]["best_san"] == "Nxd4"
    twice = [samples["analyses"][1], copy.deepcopy(samples["analyses"][1])]
    r = opening_report(twice)[0]
    assert r["games"] == 2 and r["repeated_mistake"]["san"] == "Nxe5" and r["repeated_mistake"]["games"] == 2
