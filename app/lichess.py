"""Fetch a player's recent games from Lichess's public API.

Endpoint: GET https://lichess.org/api/games/user/{username}
  - most recent games first, as PGN; public games need no login or key
  - clocks=true adds the same [%clk h:mm:ss] comments chess.com uses
Lichess asks API users to send a User-Agent and to make only one request at a time;
after an HTTP 429, wait about a minute. Spec:
https://github.com/lichess-org/api/blob/master/doc/specs/tags/games/api-games-user-username.yaml
"""
from __future__ import annotations

import io
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Callable

import chess.pgn

API = "https://lichess.org/api/games/user"
USER_AGENT = os.environ.get(
    "LICHESS_USER_AGENT", "chess-coach/0.1 (+https://github.com/pushkarc20/chess-coach)")
USERNAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{1,29}$")

# Our time-control names -> Lichess "perfType" values (standard chess only, no variants)
PERF_TYPES = {
    "bullet": ["ultraBullet", "bullet"],
    "blitz": ["blitz"],
    "rapid": ["rapid"],
    "classical": ["classical"],
    "daily": ["correspondence"],
}


class LichessError(Exception):
    """A problem worth showing to the user as-is."""


def fetch_text(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/x-chess-pgn"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        if e.code == 404:
            raise LichessError("Lichess has no player with that username — check the spelling.") from e
        if e.code == 429:
            raise LichessError("Lichess is rate-limiting requests right now. Wait a minute and try again.") from e
        raise LichessError(f"Lichess returned an error (HTTP {e.code}).") from e
    except urllib.error.URLError as e:
        raise LichessError(f"Couldn't reach Lichess ({e.reason}).") from e


def time_class(time_control: str | None) -> str | None:
    """Lichess speed from a TimeControl like "300+3": estimated game time = base + 40 x increment."""
    if not time_control or time_control in ("-", "?"):
        return "daily"  # correspondence games have no clock time control
    try:
        base, _, inc = time_control.partition("+")
        est = float(base) + 40 * float(inc or 0)
    except ValueError:
        return None
    if est < 180:
        return "bullet"  # includes ultraBullet (< 30s)
    if est < 480:
        return "blitz"
    if est < 1500:
        return "rapid"
    return "classical"


def recent_games(username: str, count: int = 20, time_classes: list[str] | None = None,
                 fetch: Callable[[str], str] | None = None) -> dict:
    """Newest-first standard-chess games for `username`, same shape as chesscom.recent_games."""
    fetch = fetch or fetch_text
    username = (username or "").strip()
    if not USERNAME_RE.match(username):
        raise LichessError("That doesn't look like a Lichess username.")
    count = max(1, min(int(count), 50))
    wanted = [c for c in (time_classes or PERF_TYPES) if c in PERF_TYPES]
    if not wanted:
        raise LichessError("Pick at least one time control.")
    perf = ",".join(p for c in wanted for p in PERF_TYPES[c])
    query = urllib.parse.urlencode({"max": count, "perfType": perf, "clocks": "true", "opening": "true",
                                    "finished": "true", "moves": "true", "tags": "true"})
    text = fetch(f"{API}/{urllib.parse.quote(username)}?{query}")  # ONE request, as Lichess asks

    out, stream = [], io.StringIO(text)
    while (game := chess.pgn.read_game(stream)) is not None:
        h = game.headers
        if h.get("Variant", "Standard") != "Standard" or game.errors or not list(game.mainline_moves()):
            continue  # skip variants and games without moves
        me = "white" if h.get("White", "").lower() == username.lower() else "black"
        rating = h.get("WhiteElo" if me == "white" else "BlackElo")
        out.append({
            "pgn": str(game),
            "url": h.get("Site"),
            "time_class": time_class(h.get("TimeControl")),
            "player_color": me,
            "player_rating": int(rating) if rating and rating.isdigit() else None,
        })
    return {"username": username, "games": out[:count], "requests": 1}
