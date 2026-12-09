"""chess.com fetching, tested without network against recorded-format data."""
import json
from pathlib import Path

import pytest

from app import chesscom

DATA = json.loads((Path(__file__).parent / "fixtures" / "chesscom_api.json").read_text())


def fake_fetch(calls):
    def fetch(url):
        calls.append(url)
        if url not in DATA:
            raise chesscom.ChessComError("Chess.com has no player or games at that address — check the username.")
        return DATA[url]
    return fetch


def test_newest_first_standard_chess_only():
    calls = []
    res = chesscom.recent_games("pushkarc20", count=10, fetch=fake_fetch(calls))
    ends = [g["end_time"] for g in res["games"]]
    assert ends == sorted(ends, reverse=True)
    assert all(g["time_class"] in chesscom.TIME_CLASSES for g in res["games"])
    assert len(res["games"]) == 5  # chess960 and the move-less game are skipped
    assert res["months_read"] == 2


def test_stops_after_enough_games_one_request_at_a_time():
    calls = []
    res = chesscom.recent_games("pushkarc20", count=2, fetch=fake_fetch(calls))
    assert len(res["games"]) == 2
    assert calls == ["https://api.chess.com/pub/player/pushkarc20/games/archives",
                     "https://api.chess.com/pub/player/pushkarc20/games/2026/11"]  # older month never requested


def test_time_class_filter_and_player_color():
    res = chesscom.recent_games("PushkarC20", count=10, time_classes=["rapid"], fetch=fake_fetch([]))
    assert {g["time_class"] for g in res["games"]} == {"rapid"}
    colors = {g["end_time"]: g["player_color"] for g in res["games"]}
    assert colors[1791000000] == "black" and colors[1793876184] == "white"  # username match is case-insensitive


def test_single_month():
    calls = []
    res = chesscom.recent_games("pushkarc20", month="2026/10", fetch=fake_fetch(calls))
    assert len(calls) == 1 and len(res["games"]) == 2


@pytest.mark.parametrize("bad", ["", "a", "bad name", "../etc", "x" * 30, "user?x=1"])
def test_rejects_unsafe_usernames(bad):
    with pytest.raises(chesscom.ChessComError):
        chesscom.recent_games(bad, fetch=fake_fetch([]))


def test_unknown_user_message():
    with pytest.raises(chesscom.ChessComError, match="check the username"):
        chesscom.recent_games("nobody_here", fetch=fake_fetch([]))


def test_endpoint(monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import app
    monkeypatch.setattr(chesscom, "fetch_json", fake_fetch([]))
    with TestClient(app) as client:
        r = client.post("/api/chesscom", json={"username": "pushkarc20", "count": 3, "time_classes": ["rapid", "blitz"]})
        assert r.status_code == 200, r.text
        body = r.json()
        assert len(body["games"]) == 3
        g = body["games"][0]
        assert g["headers"]["white"] == "pushkarc20" and g["player_rating"] == 1050 and g["time_class"] == "rapid"
        assert client.post("/api/chesscom", json={"username": "bad name"}).status_code == 400
