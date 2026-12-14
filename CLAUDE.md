# Notes for Claude Code

Chess analysis app: Stockfish computes facts, Claude explains them. Read README.md first.

Two implementations of the same analysis:
- `web/` is the product: a static site (GitHub Pages). Stockfish.js lite runs in a Web Worker; Claude is
  called from the browser with the visitor's own key. New features go here first.
- `app/` is the Python analysis API for integrators (native Stockfish). Keep it in step with `web/js/`.
- Both must pass `tests/golden/answer_key.json`. A rule change (labels, facts, clock stats) goes into
  BOTH `app/` and `web/js/`, with the answer key updated if the expected behaviour changes.

## Rules that matter
- **Chess correctness beats everything.** Any change to `app/engine.py` must keep `pytest -q` green.
  Run it several times — engine output varies slightly between runs (multithreading).
- Claude never computes chess itself. If an explanation needs a new fact (e.g. "was it a pin?"),
  add it to `moment_facts()` (app/engine.py) and `momentFacts()` (web/js/analysis.js) and pass it through
  the prompt — don't ask the model to work it out.
- The browser never sends the visitor's API key anywhere but api.anthropic.com, and never puts it in a
  share link or PDF. Keep the privacy text on the page true if behaviour changes.
- The relay (worker/) must never forward free text to Claude: it builds prompts from checked, trimmed engine
  facts only (cleanAnalysis / cleanStats). Keep its caps, origin check and IP hashing; keep worker tests green.
- Engine depth below 14 mislabels sacrifices (the Opera Game's 15.Bxd7+ shows as a blunder). Keep `MIN_DEPTH`.
- Win% thresholds (5/10/15) and the accuracy formula follow Lichess. Change only with a test showing why.
- chess.com (app/chesscom.py) and Lichess (app/lichess.py) APIs: one request at a time, always send the
  User-Agent, validate usernames before building URLs. Tests never touch the network: they use
  tests/fixtures/chesscom_api.json and tests/fixtures/lichess_export.pgn (real formats, invented games).
  CI must pass without network or API keys. Lichess says "Time forfeit" where chess.com says "won on time".
- Never put API keys in code. `ANTHROPIC_API_KEY` comes from the environment; without it the app runs in demo mode.

## Useful commands
- `cd web && python3 -m http.server 8080` → the browser app alone
- `uvicorn app.main:app --reload` → http://localhost:8000 (browser app + API, docs at /docs)
- `pytest -q` and `cd web && npm install && npm test` (the JS real-engine test needs `npm install`)
- `python -m tests.make_samples` → regenerate the instant sample reviews
- `python -m tests.inspect sample_games/samples.pgn demo_player 16` → readable per-move dump
