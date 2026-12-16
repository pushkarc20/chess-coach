"""Chess Coach analysis API (Python version).

For developers who want to integrate the analysis: send a PGN, get JSON back.
  POST /api/analyze          one game -> move-by-move analysis (labels, facts, clocks)
  POST /api/analyze_stream   same, with progress as newline-delimited JSON
  POST /api/games            fetch recent games from chess.com or Lichess
  POST /api/review           Claude coach review (needs ANTHROPIC_API_KEY on the server)
  POST /api/patterns         statistics across games (+ Claude report if a key is set)
Interactive docs at /docs. Running locally also serves the browser app (web/) at /.

Run:  uvicorn app.main:app --reload     then open http://localhost:8000
"""
from __future__ import annotations

import hashlib
import json
import mimetypes
import os
import queue
import threading
import time
from collections import defaultdict
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import chesscom, coach, lichess
from .engine import MIN_DEPTH, Engine, analyse_game, game_headers, split_pgn
from .practice import build_puzzles
from .patterns import aggregate

MAX_PGN_BYTES = 300_000
MAX_GAMES = 50
MAX_PLIES = 400
MAX_DEPTH = int(os.environ.get("MAX_DEPTH", "20"))
REVIEWS_PER_IP_PER_DAY = int(os.environ.get("REVIEWS_PER_IP_PER_DAY", "30"))  # protects your API bill

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"  # the browser app; the same page is served here for local use
mimetypes.add_type("application/wasm", ".wasm")  # the in-browser engine
state: dict = {}


@asynccontextmanager
async def lifespan(app: FastAPI):
    state["engine"] = Engine()
    yield
    state["engine"].close()


app = FastAPI(title="Chess Coach", lifespan=lifespan)

_review_cache: dict[str, dict] = {}
_usage: dict[str, list[float]] = defaultdict(list)


def _check_quota(request: Request):
    if not coach.coach_available():
        return  # demo mode costs nothing
    ip = request.client.host if request.client else "?"
    now = time.time()
    _usage[ip] = [t for t in _usage[ip] if now - t < 86_400]
    if len(_usage[ip]) >= REVIEWS_PER_IP_PER_DAY:
        raise HTTPException(429, "Daily coaching limit reached. Engine analysis still works.")
    _usage[ip].append(now)


class PgnIn(BaseModel):
    pgn: str = Field(max_length=MAX_PGN_BYTES)


class AnalyzeIn(PgnIn):
    depth: int = 16
    username: str | None = None
    color: str | None = None


class ChessComIn(BaseModel):
    source: str = "chesscom"  # "chesscom" | "lichess"
    username: str = Field(max_length=40)
    count: int = 20
    time_classes: list[str] | None = None
    month: str | None = None


class ReviewIn(BaseModel):
    analysis: dict
    rating: int | None = None


class PatternsIn(BaseModel):
    analyses: list[dict]
    rating: int | None = None
    with_coach: bool = True


@app.get("/")
def index():
    return FileResponse(WEB / "index.html")


@app.get("/samples.pgn")
def samples():
    return FileResponse(ROOT / "sample_games" / "samples.pgn", media_type="text/plain")


@app.get("/api/status")
def status():
    return {"engine": state["engine"].name, "coach": coach.coach_available(), "model": coach.MODEL}


@app.post("/api/split")
def split(body: PgnIn):
    try:
        games = split_pgn(body.pgn)
    except ValueError as e:
        raise HTTPException(400, str(e))
    if len(games) > MAX_GAMES:
        raise HTTPException(400, f"Please send at most {MAX_GAMES} games at a time.")
    return [{"index": i, "headers": game_headers(g), "pgn": str(g)} for i, g in enumerate(games)]


@app.post("/api/games")
@app.post("/api/chesscom")  # older name, kept working
def fetch_games(body: ChessComIn):
    """Fetch a player's recent games from chess.com or Lichess.
    Returns the same game shape as /api/split, plus source details."""
    try:
        if body.source == "lichess":
            res = lichess.recent_games(body.username, body.count, body.time_classes)
        elif body.source == "chesscom":
            res = chesscom.recent_games(body.username, body.count, body.time_classes, body.month)
        else:
            raise HTTPException(400, "Unknown source.")
    except (chesscom.ChessComError, lichess.LichessError) as e:
        raise HTTPException(400, str(e))
    games = []
    for g in res["games"]:
        try:
            parsed = split_pgn(g["pgn"])[0]
        except ValueError:
            continue  # skip the rare game stored without readable moves
        if not list(parsed.mainline_moves()):
            continue
        rating = g.get("player_rating") or (g.get(g["player_color"]) or {}).get("rating")
        games.append({"index": len(games), "headers": game_headers(parsed), "pgn": g["pgn"],
                      "time_class": g["time_class"], "url": g["url"], "player_color": g["player_color"],
                      "player_rating": rating, "source": body.source})
    if not games:
        raise HTTPException(400, "No standard chess games found for those filters.")
    return {"username": res["username"], "source": body.source, "games": games}


@app.post("/api/analyze")
def analyze(body: AnalyzeIn):
    try:
        games = split_pgn(body.pgn)
    except ValueError as e:
        raise HTTPException(400, str(e))
    game = games[0]
    if len(list(game.mainline_moves())) > MAX_PLIES:
        raise HTTPException(400, "That game is too long to analyse.")
    try:
        return analyse_game(state["engine"], game, depth=max(MIN_DEPTH, min(body.depth, MAX_DEPTH)),
                            username=body.username, color=body.color)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/api/analyze_stream")
def analyze_stream(body: AnalyzeIn):
    """Same as /api/analyze, but streams progress as newline-delimited JSON:
    {"type":"progress","stage":"positions","done":40,"total":95} ... then {"type":"result","analysis":{...}}"""
    try:
        game = split_pgn(body.pgn)[0]
    except ValueError as e:
        raise HTTPException(400, str(e))
    if len(list(game.mainline_moves())) > MAX_PLIES:
        raise HTTPException(400, "That game is too long to analyse.")
    q: queue.Queue = queue.Queue()

    def work():
        try:
            a = analyse_game(state["engine"], game, depth=max(MIN_DEPTH, min(body.depth, MAX_DEPTH)),
                             username=body.username, color=body.color,
                             progress=lambda stage, done, total: q.put(
                                 {"type": "progress", "stage": stage, "done": done, "total": total}))
            q.put({"type": "result", "analysis": a})
        except Exception as e:  # report instead of hanging the page
            q.put({"type": "error", "detail": str(e)})
        q.put(None)

    threading.Thread(target=work, daemon=True).start()

    def lines():
        while (item := q.get()) is not None:
            yield json.dumps(item) + "\n"

    return StreamingResponse(lines(), media_type="application/x-ndjson")


@app.post("/api/review")
def review(body: ReviewIn, request: Request):
    ucis = [m.get("uci") for m in body.analysis.get("moves", [])]
    key = hashlib.sha256(json.dumps([ucis, body.analysis.get("player_color"), body.rating,
                                     coach.coach_available()]).encode()).hexdigest()
    if key in _review_cache:
        return _review_cache[key]
    _check_quota(request)
    try:
        out = coach.review_game(body.analysis, body.rating)
    except Exception as e:  # surface API problems clearly
        raise HTTPException(502, f"Coach unavailable: {e}")
    _review_cache[key] = out
    return out


@app.post("/api/patterns")
def patterns(body: PatternsIn, request: Request):
    if not body.analyses:
        raise HTTPException(400, "No games to summarise.")
    stats = aggregate(body.analyses)
    report = None
    if body.with_coach and len(body.analyses) >= 2:
        _check_quota(request)
        try:
            report = coach.review_patterns(stats, body.rating)
        except Exception as e:
            raise HTTPException(502, f"Coach unavailable: {e}")
    return {"stats": stats, "report": report}


@app.post("/api/puzzles")
def puzzles(body: PatternsIn):
    """Each mistake or blunder the player made becomes a puzzle: the position before it and the engine's best move.
    Grade answers with app.practice.grade (compare the answer's evaluation with the best move's, same depth)."""
    if not body.analyses:
        raise HTTPException(400, "No games to build puzzles from.")
    return {"puzzles": build_puzzles(body.analyses)}


# The browser app's files (scripts, engine, pieces, samples). Mounted last so the API routes win.
app.mount("/", StaticFiles(directory=WEB), name="web")
