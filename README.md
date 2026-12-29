# ♞ Chess Coach

[![tests](https://github.com/pushkarc20/chess-coach/actions/workflows/tests.yml/badge.svg)](https://github.com/pushkarc20/chess-coach/actions/workflows/tests.yml)

**See why you lost, not just where.** Free game review for improving players: Stockfish finds
your mistakes, right in your browser, and Claude explains them **at your rating**, with one habit
to practise.

**Try it: [pushkarc20.github.io/chess-coach](https://pushkarc20.github.io/chess-coach/)** — pick chess.com or
Lichess, type a username, or open a sample review instantly. No account, nothing to install.

![Chess Coach reviewing a real game: board with played (red) and best (green) move arrows, evaluation graph, annotated move list and a Claude coach review](docs/coach-review.png)

*A real game reviewed by Claude: engine arrows on the board, evaluation graph with mistakes marked, and coaching pitched at a ~1000 rating.*

## What it does

- **Your games in one click**, from chess.com or Lichess (or paste a PGN): most recent first,
  filtered by time control.
- **Whole-game analysis**: every position evaluated by Stockfish; moves labelled best / good /
  inaccuracy / mistake / blunder by win-probability loss (the same thresholds Lichess uses). Moves that
  look bad are re-checked deeper, so sacrifices aren't punished as blunders.
- **Grounded facts** for each mistake: what the opponent's best reply attacks, material lost, mate
  allowed or missed, time spent. Claude explains only these facts and never invents variations.
- **Coach review** (Claude): the game's main lesson, each key moment in plain language, a thinking
  habit, chances your opponent gave you, and what to practise.
- **Practise your mistakes**: every mistake or blunder you made becomes a puzzle (the position before it; find a better move). Hints come from the engine facts, Stockfish checks each answer, and missed ones come back at the end of the round.
- **Saved puzzles**: ones you miss are kept in your browser and come back after 1, 3, 7, 14 and 30 days while you keep solving them ("puzzles due for review" on the start page, no re-analysis needed).
- **Progress over time**: each improvement plan saves a small snapshot (accuracy, mistakes and blunders per game, errors per 100 moves by phase, score) in your browser; the next plan shows what changed.
- **Opening report**: results for each opening and colour, opening errors per game, and your first mistake in it, with a move you got wrong in more than one game shown first, plus the engine's better move.
- **Play it out vs a bot**: from a puzzle, any move in a game, or the start, play on against a practice bot at about your rating (600–2400). Stockfish finds the top few moves and the bot sometimes picks a worse one, more often at lower ratings (web/js/bot.js). Finished games can be analysed like any other.
- **Improvement plan across games**: errors by phase and type, results by opening, and 3 ranked ideas (why, what to practise, what to watch for in your next games). It says how much to trust it: analyse 10+ games for a solid plan.
- **How you use your clock**: think time by phase, how often fast vs. slow moves go wrong,
  time-trouble errors, games lost on time.
- **Share and export**: a share link that opens the same game for anyone, and a PDF with a board
  diagram for each key moment.

## How it works

```
your games ──▶ Stockfish (in your browser) ──▶ grounded facts ──▶ Claude (your key, optional)
 chess.com      every position, labels          threats, material,   explains at your rating;
 / Lichess      each move                       mate, clock use      never calculates chess
```

The page is a static site: Stockfish 19 (the "lite, single-threaded" WebAssembly build, about
1.8 MB) runs in a Web Worker on the visitor's device, using one CPU core while it analyses. A game
takes about 1–3 minutes. Games come straight from chess.com's and Lichess's public APIs, which
allow browser requests.

**Claude coach reviews, two ways:**
- **Free coach:** a few reviews a day per visitor through a small relay ([worker/](worker/README.md), a
  Cloudflare Worker). The relay receives the game's engine facts, builds the prompt itself and calls Claude with
  a key kept in Cloudflare, under per-visitor and daily caps and a Console spend limit.
- **Your own key:** stays in the browser (session only, unless "remember on this device" is ticked) and is sent
  only to Anthropic, with the `anthropic-dangerous-direct-browser-access` header Anthropic requires for browser
  calls. A review is about 3,000 tokens.

**Privacy:** no account and no cookies. The relay keeps a one-way hash of IP address and date for two days
to enforce limits. Visits and feature use are counted with GoatCounter (cookie-free, no personal data).
Share links contain the game's moves (compressed into the link), never a key. Settings live in
[`web/js/config.js`](web/js/config.js).

## Run it yourself

The site is plain files, so any static server works:

```bash
cd web && python3 -m http.server 8080     # then open http://localhost:8080
```

GitHub Pages publishes `web/` on every push to `main` (`.github/workflows/pages.yml`).

## Python analysis API (for developers)

The `app/` folder is the same analysis as a Python service, for integrating it elsewhere: send a
PGN, get JSON back. It uses native Stockfish (faster and stronger than the browser build), and
running it locally also serves the browser app at `/`.

```bash
brew install stockfish            # or: sudo apt install stockfish   (Windows: set STOCKFISH_PATH)
pip install -r requirements.txt
echo 'ANTHROPIC_API_KEY=sk-ant-...' > .env    # optional, for /api/review and /api/patterns
uvicorn app.main:app --reload     # API docs at http://localhost:8000/docs
```

| Endpoint | What it does |
|---|---|
| `POST /api/analyze` | One game (PGN) → move-by-move analysis: labels, evals, best moves, facts, clocks |
| `POST /api/analyze_stream` | Same, with progress as newline-delimited JSON |
| `POST /api/games` | Recent games from chess.com or Lichess (`source`, `username`, `count`, `time_classes`) |
| `POST /api/review` | Claude coach review of an analysis (needs `ANTHROPIC_API_KEY`) |
| `POST /api/patterns` | Statistics across analyses, plus a Claude report when a key is set |

| Variable | Default | What it does |
|---|---|---|
| `ANTHROPIC_API_KEY` | – | Turns on Claude coaching in the API. Without it: demo mode. |
| `COACH_MODEL` | `claude-sonnet-5-5` | Which Claude model writes the explanations. |
| `STOCKFISH_PATH` | auto-detect | Path to the Stockfish binary. |
| `MAX_DEPTH` | 20 | Highest engine depth a request may ask for (minimum is 14). |
| `POSITION_TIME` / `RECHECK_TIME` | 0.8 / 2.0 | Seconds per position beyond depth 14 / for re-checking a suspected mistake. |
| `CHESSCOM_USER_AGENT` / `LICHESS_USER_AGENT` | `chess-coach/0.1 (+repo URL)` | How the API identifies itself to those sites. |
| `REVIEWS_PER_IP_PER_DAY` | 30 | Cap on Claude calls per caller. |

## Development

Both versions are checked against one shared answer key (`tests/golden/answer_key.json`): what any
sound engine agrees on about the sample games (Morphy plays cleanly, 3...Nf6 allows Qxf7#, and so on).
If the Python and browser analyses ever drift apart, CI fails.

```bash
pytest -q                          # Python: chess correctness, answer key, chess.com/Lichess clients, clock stats
cd web && npm install && npm test  # browser: unit tests + the answer key with the real in-browser engine
cd worker && npm test              # relay: caps, input checking, origin check (fake Anthropic and KV)
python -m tests.make_samples       # regenerate the instant sample reviews (web/samples/samples.json)
```

```
web/index.html      the app (board, eval graph, move list, coach, patterns, share, PDF)
web/js/             analysis.js (engine port), engine.js (UCI over a Worker), patterns.js, sources.js, coach.js
web/vendor/         Stockfish.js 19 lite (GPL-3.0) and chess.js (BSD-2-Clause)
web/js/config.js    relay address, GoatCounter code, About links
web/og.png          social preview card (source: web/og-card.html)
worker/             free coach relay (Cloudflare Worker) + its tests and setup guide
app/                Python analysis API (FastAPI): engine.py, coach.py, patterns.py, chesscom.py, lichess.py
tests/              Python tests, shared answer key, recorded chess.com/Lichess data (tests never use the network)
```

## Ideas for next steps

1. Turn your blunders into puzzles you practise (spaced repetition).
2. A bot that plays at your level and explains its plans as it goes.
3. Measure whether coaching works: does the same mistake type get rarer after a review?

## License

MIT for this project's code — see [LICENSE](LICENSE).

Included third-party files keep their own licenses:
- **Stockfish.js 19** (`web/vendor/stockfish-19-lite-single.*`), GPL-3.0 — see
  [web/vendor/stockfish.COPYING.txt](web/vendor/stockfish.COPYING.txt); source at
  [github.com/nmrugg/stockfish.js](https://github.com/nmrugg/stockfish.js) (v19.0.2) and
  [official-stockfish/Stockfish](https://github.com/official-stockfish/Stockfish). It runs as a separate
  program in a Web Worker and is spoken to over UCI. The Python API runs native Stockfish as an
  external process and does not include it.
- **chess.js** (`web/vendor/chess.js`), BSD-2-Clause — see [web/vendor/chess.js.LICENSE](web/vendor/chess.js.LICENSE).
- **Chess piece images**: the "Cburnett" set by Colin M.L. Burnett, BSD license — see
  [web/pieces/LICENSE.md](web/pieces/LICENSE.md).
