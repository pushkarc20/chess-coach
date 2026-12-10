"""Lichess fetching, tested without network against an export in Lichess's documented PGN format."""
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest

from app import lichess

EXPORT = (Path(__file__).parent / "fixtures" / "lichess_export.pgn").read_text()


def fake_fetch(calls, text=EXPORT):
    def fetch(url):
        calls.append(url)
        if "/nobody_here?" in url:
            raise lichess.LichessError("Lichess has no player with that username — check the spelling.")
        return text
    return fetch


def test_one_request_with_the_right_options():
    calls = []
    lichess.recent_games("pushkarc20", count=12, fetch=fake_fetch(calls))
    assert len(calls) == 1  # Lichess asks for one request at a time; we only ever make one
    url = urlparse(calls[0])
    assert url.path == "/api/games/user/pushkarc20"
    q = parse_qs(url.query)
    assert q["max"] == ["12"] and q["clocks"] == ["true"] and q["opening"] == ["true"]
    assert set(q["perfType"][0].split(",")) == {"ultraBullet", "bullet", "blitz", "rapid", "classical", "correspondence"}


def test_time_control_filter_maps_to_perf_types():
    calls = []
    lichess.recent_games("pushkarc20", time_classes=["daily", "blitz"], fetch=fake_fetch(calls))
    assert set(parse_qs(urlparse(calls[0]).query)["perfType"][0].split(",")) == {"correspondence", "blitz"}


def test_parses_games_skips_variants_and_finds_player():
    res = lichess.recent_games("pushkarc20", count=10, fetch=fake_fetch([]))
    games = res["games"]
    assert len(games) == 3  # the Chess960 game is skipped
    assert [g["time_class"] for g in games] == ["blitz", "rapid", "daily"]
    assert [g["player_color"] for g in games] == ["white", "black", "white"]  # case-insensitive match
    assert games[0]["player_rating"] == 1180 and games[1]["player_rating"] == 1175
    assert "[%clk 0:04:20]" in games[0]["pgn"]  # clock comments survive for the clock view
    assert games[0]["url"] == "https://lichess.org/AbCd1234"


@pytest.mark.parametrize("tc,expected", [("15+0", "bullet"), ("60+0", "bullet"), ("180+2", "blitz"),
                                         ("300+0", "blitz"), ("600+5", "rapid"), ("1800+20", "classical"),
                                         ("-", "daily"), (None, "daily")])
def test_time_class(tc, expected):
    assert lichess.time_class(tc) == expected


@pytest.mark.parametrize("bad", ["", "a", "bad name", "../etc", "x" * 31, "user?max=9999", "_lead"])
def test_rejects_unsafe_usernames(bad):
    calls = []
    with pytest.raises(lichess.LichessError):
        lichess.recent_games(bad, fetch=fake_fetch(calls))
    assert calls == []  # nothing is requested for a bad username


def test_unknown_user_message():
    with pytest.raises(lichess.LichessError, match="check the spelling"):
        lichess.recent_games("nobody_here", fetch=fake_fetch([]))


def test_endpoint_and_lost_on_time(monkeypatch):
    from fastapi.testclient import TestClient

    from app.main import app
    from app.patterns import clock_stats
    monkeypatch.setattr(lichess, "fetch_text", fake_fetch([]))
    with TestClient(app) as client:
        r = client.post("/api/games", json={"source": "lichess", "username": "pushkarc20", "count": 5})
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["source"] == "lichess" and len(body["games"]) == 3
        assert body["games"][0]["headers"]["opening"].startswith("Italian Game")
        assert client.post("/api/games", json={"source": "nowhere", "username": "pushkarc20"}).status_code == 400
        # Lichess says "Time forfeit"; the clock view must count it as a game lost on time
        a = client.post("/api/analyze", json={"pgn": body["games"][0]["pgn"], "username": "pushkarc20", "depth": 14}).json()
    assert clock_stats([a])["lost_on_time"] == 1
