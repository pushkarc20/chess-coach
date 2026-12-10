"""Fetch a player's recent games from chess.com's public Published-Data API (PubAPI).

No API key is needed. Chess.com asks API users to:
  - identify the app with a User-Agent that includes a way to contact the developer, and
  - make requests one at a time (parallel requests may get HTTP 429).
Both are followed here. Docs: https://www.chess.com/news/view/published-data-api
"""
from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.request
from typing import Callable

API = "https://api.chess.com/pub"
USER_AGENT = os.environ.get(
    "CHESSCOM_USER_AGENT", "chess-coach/0.1 (+https://github.com/pushkarc20/chess-coach)")
USERNAME_RE = re.compile(r"^[A-Za-z0-9_-]{3,25}$")
TIME_CLASSES = ("bullet", "blitz", "rapid", "daily")
MAX_MONTHS = 12  # never scan more than a year of archives in one request


class ChessComError(Exception):
    """A problem worth showing to the user as-is."""


def fetch_json(url: str, retries: int = 1) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            raise ChessComError("Chess.com has no player or games at that address — check the username.") from e
        if e.code == 429 and retries > 0:
            time.sleep(float(e.headers.get("Retry-After") or 2))
            return fetch_json(url, retries - 1)
        if e.code == 429:
            raise ChessComError("Chess.com is rate-limiting requests right now. Wait a minute and try again.") from e
        raise ChessComError(f"Chess.com returned an error (HTTP {e.code}).") from e
    except urllib.error.URLError as e:
        raise ChessComError(f"Couldn't reach chess.com ({e.reason}).") from e


def recent_games(username: str, count: int = 20, time_classes: list[str] | None = None,
                 month: str | None = None, fetch: Callable[[str], dict] | None = None) -> dict:
    """Newest-first standard-chess games for `username`.

    count:        how many games to return (1-50)
    time_classes: subset of bullet/blitz/rapid/daily (None = all)
    month:        "YYYY/MM" to take games from one month only (None = most recent)
    fetch:        injectable for tests (no network)
    """
    fetch = fetch or fetch_json
    username = (username or "").strip()
    if not USERNAME_RE.match(username):
        raise ChessComError("That doesn't look like a chess.com username.")
    count = max(1, min(int(count), 50))
    wanted = set(time_classes or TIME_CLASSES) & set(TIME_CLASSES)
    if not wanted:
        raise ChessComError("Chess.com has no classical time control; its longest are Rapid and Daily.")

    if month:
        if not re.match(r"^\d{4}/\d{2}$", month):
            raise ChessComError("Month must look like 2026/11.")
        archive_urls = [f"{API}/player/{username.lower()}/games/{month}"]
    else:
        archives = fetch(f"{API}/player/{username.lower()}/games/archives").get("archives", [])
        if not archives:
            raise ChessComError(f"{username} has no games on chess.com yet.")
        archive_urls = list(reversed(archives))[:MAX_MONTHS]  # newest month first

    picked, months_read = [], 0
    for url in archive_urls:  # one request at a time, as chess.com asks
        months_read += 1
        games = fetch(url).get("games", [])
        games = [g for g in games if g.get("rules") == "chess" and g.get("time_class") in wanted and g.get("pgn")]
        games.sort(key=lambda g: g.get("end_time", 0), reverse=True)
        picked.extend(games)
        if len(picked) >= count:
            break
    picked = picked[:count]

    out = []
    for g in picked:
        w, b = g.get("white", {}), g.get("black", {})
        me = "white" if w.get("username", "").lower() == username.lower() else "black"
        out.append({
            "pgn": g["pgn"],
            "url": g.get("url"),
            "end_time": g.get("end_time"),
            "time_class": g.get("time_class"),
            "rated": g.get("rated"),
            "player_color": me,
            "white": {"username": w.get("username"), "rating": w.get("rating"), "result": w.get("result")},
            "black": {"username": b.get("username"), "rating": b.get("rating"), "result": b.get("result")},
        })
    return {"username": username, "games": out, "months_read": months_read}
