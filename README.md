# ♞ Chess Coach

[![tests](https://github.com/pushkarc20/chess-coach/actions/workflows/tests.yml/badge.svg)](https://github.com/pushkarc20/chess-coach/actions/workflows/tests.yml)

Fetch your games from chess.com or Lichess (or paste PGN) → Stockfish analyses every move → Claude explains your
mistakes **at your rating level** and finds patterns across many games.

![Chess Coach reviewing a real game: board with played (red) and best (green) move arrows, evaluation graph, annotated move list and a Claude coach review](docs/coach-review.png)

*A real game reviewed by Claude: engine arrows on the board, evaluation graph with mistakes marked, and coaching pitched at a ~1000 rating.*

- **Your games in one click, from chess.com or Lichess**: pick the site, type a username,
  choose how many games and a time control (all time controls by default). Games come
  from each site's public API (no login, no key).
- **Whole-game analysis**: every position evaluated by Stockfish; moves labelled
  best / good / inaccuracy / mistake / blunder using win-probability loss (same
  thresholds as Lichess). Moves that look bad get re-checked deeper so sacrifices
  aren't punished.
- **Grounded facts**: for each bad move it works out what the opponent's best reply
  attacks, whether material is lost, whether mate was allowed or missed, how long you
  thought (from chess.com clock data). Claude is told to explain only these facts,
  never to invent variations.
- **Coach review** (Claude): headline lesson, each key moment explained in plain
  language + a thinking habit, chances your opponent gave you, what to practise.
- **Patterns** across games: errors by phase, error types, results by opening →
  Claude turns it into a weekly plan.
- **How you use your clock** (from chess.com clock data): think time per phase, how
  often fast vs. slow moves go wrong, time-trouble errors, games lost on time.
- Works without an API key in **demo mode** (template text instead of Claude).

## Run it locally

```bash
# 1. Stockfish
brew install stockfish            # macOS
sudo apt install stockfish        # Ubuntu/Debian
# Windows: download from https://stockfishchess.org/download/ and set STOCKFISH_PATH

# 2. Python deps (Python 3.10+)
pip install -r requirements.txt

# 3. Optional: real coaching — put your key in a .env file in the project folder
#    (loaded automatically; never committed). Key from console.anthropic.com,
#    pay-per-use, separate from a Claude subscription.
echo 'ANTHROPIC_API_KEY=sk-ant-...' > .env

# 4. Start
uvicorn app.main:app --reload
# open http://localhost:8000  → "Try sample games"
```

Getting your games: pick chess.com or Lichess and type your username in the app. (Or paste a PGN from
any site: on chess.com open a game → Share → PGN.)

## Settings (environment variables)

| Variable | Default | What it does |
|---|---|---|
| `ANTHROPIC_API_KEY` | – | Turns on Claude coaching. Without it: demo mode. |
| `COACH_MODEL` | `claude-sonnet-5-5` | Which Claude model writes the explanations. |
| `STOCKFISH_PATH` | auto-detect | Path to the Stockfish binary. |
| `MAX_DEPTH` | 20 | Highest engine depth a request may ask for (min is 14). |
| `POSITION_TIME` | 0.8 | Extra seconds per position beyond depth 14 (depth 14 is always reached). |
| `RECHECK_TIME` | 2.0 | Seconds for re-checking a move that looks like a mistake. |
| `CHESSCOM_USER_AGENT` | `chess-coach/0.1 (+repo URL)` | How the app identifies itself to chess.com's API (they ask for a contact). |
| `LICHESS_USER_AGENT` | `chess-coach/0.1 (+repo URL)` | Same, for the Lichess API. |
| `REVIEWS_PER_IP_PER_DAY` | 30 | Cap on Claude calls per visitor — protects your API bill if public. |

## Costs if you make it public

Stockfish is free; it only costs CPU. A game review prompt is ~1,000 input tokens
plus the answer, billed to **your** API key. Reviews are cached (the same game is
never explained twice) and capped per IP per day. Engine-only analysis never calls
Claude. Before going public, consider moving Stockfish into the browser
(stockfish.js / WebAssembly) so visitors' computers do the engine work.

## Project layout

```
app/engine.py     Stockfish analysis, move labels, grounded facts per mistake
app/coach.py      Claude prompts (rating-aware) + demo mode
app/patterns.py   statistics across games incl. clock use (no AI)
app/chesscom.py   fetches recent games from chess.com's public API
app/lichess.py    fetches recent games from Lichess's public API
app/main.py       FastAPI server: /api/games (chess.com or Lichess), /api/split, /api/analyze(_stream), /api/review, /api/patterns
static/index.html the whole web page (board, eval graph, move list, coach, patterns)
tests/            pytest -q: chess correctness, chess.com + Lichess clients (recorded data, no network), clock stats;
                  tests/inspect.py prints a game's analysis
sample_games/     test PGNs
```

## Ideas for next steps

1. Turn your blunders into puzzles you practise (spaced repetition).
2. Move Stockfish into the browser for a cheap public version.
3. Weekly scheduled report e-mailed to you.

## License

MIT — see [LICENSE](LICENSE). Stockfish is a separate program (GPL-3.0) that this app
runs as an external process; it is not included in this repository.

Chess piece images: the "Cburnett" set by Colin M.L. Burnett, used under the BSD
license — see [static/pieces/LICENSE.md](static/pieces/LICENSE.md).
