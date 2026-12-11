"""Add real Claude coach reviews to the instant sample games (web/samples/samples.json), so first-time
visitors see what the coach actually writes. Uses ANTHROPIC_API_KEY from .env; costs well under a cent.

Run from the repo root:  python -m tests.add_sample_reviews
"""
import json
from pathlib import Path

from app import coach
from app.patterns import aggregate

RATING = 1050  # the level the sample reviews are written for
PATH = Path("web/samples/samples.json")

if not coach.coach_available():
    raise SystemExit("No ANTHROPIC_API_KEY found. Put it in .env in the project folder and try again.")

data = json.loads(PATH.read_text())
reviews, tokens = {}, 0
for i, a in enumerate(data["analyses"]):
    name = f"{a['headers'].get('white')} vs {a['headers'].get('black')}"
    print(f"Reviewing game {i + 1} of {len(data['analyses'])}: {name} ...", flush=True)
    r = coach.review_game(a, RATING)
    r["_sample"] = True
    reviews[str(i)] = r
    tokens += r["_usage"]["input_tokens"] + r["_usage"]["output_tokens"]
    print(f"  {r['headline']}")

print("Writing the pattern report across the sample games ...", flush=True)
report = coach.review_patterns(aggregate(data["analyses"]), RATING)
report["_sample"] = True
tokens += report["_usage"]["input_tokens"] + report["_usage"]["output_tokens"]

data["reviews"], data["patterns_report"], data["review_rating"] = reviews, report, RATING
PATH.write_text(json.dumps(data))
print(f"Done: {len(reviews)} reviews + 1 pattern report, {tokens:,} tokens in total ({coach.MODEL}). Saved to {PATH}.")
