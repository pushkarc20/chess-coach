"""Print a readable analysis of every game in a PGN file (dev helper)."""
import json
import sys
import time

from app.engine import Engine, analyse_game, split_pgn

path = sys.argv[1]
username = sys.argv[2] if len(sys.argv) > 2 else None
depth = int(sys.argv[3]) if len(sys.argv) > 3 else 14
eng = Engine()
for g in split_pgn(open(path).read()):
    t = time.time()
    a = analyse_game(eng, g, depth=depth, username=username)
    h = a["headers"]
    print(f"\n=== {h.get('white')} vs {h.get('black')}  ({time.time()-t:.1f}s, player={a['player_color']})")
    print("summary:", a["summary"])
    for m in a["moves"]:
        flag = "" if m["label"] in ("best", "good") else f"  <-- {m['label'].upper()} (-{m['win_loss']}%) best {m['best_san']}"
        clk = f" clk={m['clock']} spent={m['time_spent']}" if m["clock"] is not None else ""
        print(f"{m['move_number']}{'.' if m['color']=='white' else '...'} {m['san']:7} {m['eval_after']:>6}{clk}{flag}")
        if "facts" in m:
            print("      facts:", json.dumps(m["facts"]))
    print("key moments:", a["key_moments"], "missed chances:", a["missed_chances"])
eng.close()
