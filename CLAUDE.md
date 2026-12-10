# Notes for Claude Code

Chess analysis app: Stockfish computes facts, Claude explains them. Read README.md first.

## Rules that matter
- **Chess correctness beats everything.** Any change to `app/engine.py` must keep `pytest -q` green.
  Run it several times — engine output varies slightly between runs (multithreading).
- Claude never computes chess itself. If an explanation needs a new fact (e.g. "was it a pin?"),
  add it to `moment_facts()` in engine.py and pass it through the prompt — don't ask the model to work it out.
- Engine depth below 14 mislabels sacrifices (the Opera Game's 15.Bxd7+ shows as a blunder). Keep `MIN_DEPTH`.
- Win% thresholds (5/10/15) and the accuracy formula follow Lichess. Change only with a test showing why.
- chess.com (app/chesscom.py) and Lichess (app/lichess.py) APIs: one request at a time, always send the
  User-Agent, validate usernames before building URLs. Tests never touch the network: they use
  tests/fixtures/chesscom_api.json and tests/fixtures/lichess_export.pgn (real formats, invented games).
  CI must pass without network or API keys. Lichess says "Time forfeit" where chess.com says "won on time".
- Never put API keys in code. `ANTHROPIC_API_KEY` comes from the environment; without it the app runs in demo mode.

## Useful commands
- `uvicorn app.main:app --reload` → http://localhost:8000
- `pytest -q`
- `python -m tests.inspect sample_games/samples.pgn demo_player 16` → readable per-move dump
