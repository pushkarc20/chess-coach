"""Regenerate web/samples/samples.json: the sample games, analysed ahead of time so the demo is instant.
Run from the repo root:  python -m tests.make_samples"""
import json

from app.engine import Engine, analyse_game, game_headers, split_pgn

eng = Engine()
games, analyses = [], []
for g in split_pgn(open("sample_games/samples.pgn").read()):
    analyses.append(analyse_game(eng, g, depth=16, username="demo_player"))
    games.append({"headers": game_headers(g), "pgn": str(g), "source": "sample"})
eng.close()
json.dump({"about": "Sample games analysed ahead of time by the Python version (same data format as the browser). "
                    "Regenerate with: python -m tests.make_samples",
           "open": 1, "games": games, "analyses": analyses}, open("web/samples/samples.json", "w"))
print("wrote web/samples/samples.json")
