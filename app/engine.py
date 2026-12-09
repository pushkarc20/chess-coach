"""Whole-game analysis: runs Stockfish on every position of a PGN game and
turns the raw evaluations into facts a coach can talk about.

Everything here is deterministic and engine-backed. Claude never decides
what the evaluation is; it only explains the facts this module produces.
"""
from __future__ import annotations

import io
import math
import os
import shutil
import threading
from dataclasses import dataclass

import chess
import chess.engine
import chess.pgn

PIECE_VALUE = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 0}
PIECE_NAME = {chess.PAWN: "pawn", chess.KNIGHT: "knight", chess.BISHOP: "bishop",
              chess.ROOK: "rook", chess.QUEEN: "queen", chess.KING: "king"}

# Thresholds on the win-probability scale (0-100), same as Lichess uses.
INACCURACY, MISTAKE, BLUNDER = 5.0, 10.0, 15.0
MATE_CP = 10_000  # how a forced mate is represented when a number is needed

# Speed vs. correctness: every position is always searched to at least MIN_DEPTH (below 14,
# sacrifices get mislabelled — see tests). Anything deeper is limited by a time budget so a
# long game can't take minutes.
MIN_DEPTH = 14
POSITION_TIME = float(os.environ.get("POSITION_TIME", "0.8"))   # seconds per position beyond MIN_DEPTH
RECHECK_TIME = float(os.environ.get("RECHECK_TIME", "2.0"))     # seconds for re-checking a flagged move


def find_stockfish() -> str:
    for cand in (os.environ.get("STOCKFISH_PATH"), shutil.which("stockfish"), "/usr/games/stockfish",
                 "/opt/homebrew/bin/stockfish", "/usr/local/bin/stockfish"):
        if cand and os.path.exists(cand):
            return cand
    raise RuntimeError("Stockfish not found. Install it (brew/apt install stockfish) or set STOCKFISH_PATH.")


class Engine:
    """One long-lived Stockfish process shared by the app (guarded by a lock)."""

    def __init__(self, path: str | None = None, threads: int | None = None, hash_mb: int = 128):
        self._engine = chess.engine.SimpleEngine.popen_uci(path or find_stockfish())
        self._engine.configure({"Threads": threads or max(1, (os.cpu_count() or 2) - 0), "Hash": hash_mb})
        self._lock = threading.Lock()
        self.name = self._engine.id.get("name", "Stockfish")

    def analyse(self, board: chess.Board, limit: chess.engine.Limit) -> chess.engine.InfoDict:
        with self._lock:
            return self._engine.analyse(board, limit)

    def close(self):
        # On Ctrl+C the OS often stops Stockfish before we do; that's fine, nothing to clean up.
        try:
            self._engine.quit()
        except (chess.engine.EngineTerminatedError, chess.engine.EngineError, OSError):
            pass


# ---------- small helpers ----------

def win_pct(cp: int) -> float:
    """White's winning chances (0-100) from a centipawn score (Lichess formula)."""
    return 50 + 50 * (2 / (1 + math.exp(-0.00368208 * cp)) - 1)


def move_accuracy(win_before: float, win_after: float) -> float:
    """Per-move accuracy 0-100 from the mover's win% drop (Lichess formula)."""
    acc = 103.1668 * math.exp(-0.04354 * max(0.0, win_before - win_after)) - 3.1669
    return max(0.0, min(100.0, acc))


def material(board: chess.Board, color: chess.Color) -> int:
    return sum(PIECE_VALUE[p.piece_type] for p in board.piece_map().values() if p.color == color)


def material_diff(board: chess.Board, color: chess.Color) -> int:
    return material(board, color) - material(board, not color)


def phase(board: chess.Board) -> str:
    non_pawn = sum(PIECE_VALUE[p.piece_type] for p in board.piece_map().values()
                   if p.piece_type not in (chess.PAWN, chess.KING))
    if non_pawn <= 26:
        return "endgame"
    if board.fullmove_number <= 10:
        return "opening"
    return "middlegame"


def line_san(board: chess.Board, moves: list[chess.Move], limit: int = 6) -> list[str]:
    b, out = board.copy(), []
    for m in moves[:limit]:
        if m not in b.legal_moves:
            break
        out.append(b.san(m))
        b.push(m)
    return out


def play_line(board: chess.Board, moves: list[chess.Move], plies: int, max_plies: int = 12) -> chess.Board:
    """Play at least `plies` moves of a line, then keep going while captures/checks are
    still happening, so material is never counted in the middle of an exchange."""
    b = board.copy()
    for i, m in enumerate(moves[:max_plies]):
        if m not in b.legal_moves:
            break
        if i >= plies and not (b.is_capture(m) or b.is_check() or b.gives_check(m)):
            break
        b.push(m)
    return b


def forked_targets(board: chess.Board, square: chess.Square) -> list[str]:
    """Valuable enemy pieces attacked by the piece on `square` (to spot forks)."""
    piece = board.piece_at(square)
    if not piece:
        return []
    targets = []
    for sq in board.attacks(square):
        t = board.piece_at(sq)
        if not t or t.color == piece.color:
            continue
        # counts as a real target if it's the king, worth more than the attacker, or undefended
        worth_it = (t.piece_type == chess.KING or PIECE_VALUE[t.piece_type] > PIECE_VALUE[piece.piece_type]
                    or (PIECE_VALUE[t.piece_type] >= 3 and not board.is_attacked_by(t.color, sq)))
        if worth_it:
            targets.append(f"{PIECE_NAME[t.piece_type]} on {chess.square_name(sq)}")
    return targets


@dataclass
class PositionEval:
    cp_white: int          # centipawns from White's view (mate mapped to +-MATE_CP)
    mate_white: int | None  # moves to mate from White's view, if any
    win_white: float       # White's winning chances 0-100
    pv: list[chess.Move]


def evaluate(engine: Engine, board: chess.Board, depth: int, max_time: float | None = None) -> PositionEval:
    if board.is_checkmate():
        # side to move is mated
        cp = -MATE_CP if board.turn == chess.WHITE else MATE_CP
        return PositionEval(cp, 0, 0.0 if board.turn == chess.WHITE else 100.0, [])
    if board.is_game_over():
        return PositionEval(0, None, 50.0, [])
    floor = min(depth, MIN_DEPTH)
    info = engine.analyse(board, chess.engine.Limit(depth=floor))          # guaranteed minimum
    if depth > floor:
        deeper = engine.analyse(board, chess.engine.Limit(depth=depth, time=max_time))  # warm hash, time-boxed
        if deeper.get("depth", 0) >= info.get("depth", 0) and "score" in deeper:
            info = deeper
    score = info["score"].white()
    mate = score.mate()
    cp = score.score(mate_score=MATE_CP)
    win = 100.0 if (mate is not None and mate > 0) else 0.0 if mate is not None else win_pct(cp)
    return PositionEval(cp, mate, win, list(info.get("pv", [])))


def fmt_eval(ev: PositionEval) -> str:
    if ev.mate_white is not None:
        if ev.mate_white == 0:
            return "#"
        return f"M{ev.mate_white}" if ev.mate_white > 0 else f"-M{abs(ev.mate_white)}"
    return f"{ev.cp_white / 100:+.1f}"


def classify(loss: float, was_best: bool, before: PositionEval, after: PositionEval, mover: chess.Color) -> str:
    if was_best:
        return "best"
    sign = 1 if mover == chess.WHITE else -1
    had_mate = before.mate_white is not None and before.mate_white * sign > 0
    allows_mate = after.mate_white is not None and after.mate_white * sign < 0 and not (
        before.mate_white is not None and before.mate_white * sign < 0)
    if allows_mate:
        return "blunder"
    if loss >= BLUNDER:
        return "blunder"
    if loss >= MISTAKE or (had_mate and not (after.mate_white is not None and after.mate_white * sign > 0)):
        return "mistake"
    if loss >= INACCURACY:
        return "inaccuracy"
    return "good"


# ---------- PGN handling ----------

def split_pgn(pgn_text: str) -> list[chess.pgn.Game]:
    stream, games = io.StringIO(pgn_text), []
    while True:
        game = chess.pgn.read_game(stream)
        if game is None:
            break
        if game.errors:
            raise ValueError(f"Could not read the PGN: {game.errors[0]}")
        games.append(game)
    if not games:
        raise ValueError("No games found in the PGN.")
    return games


def game_headers(game: chess.pgn.Game) -> dict:
    h = game.headers
    opening = h.get("Opening") or (h.get("ECOUrl", "").rsplit("/", 1)[-1].replace("-", " ") or None)
    return {k: v for k, v in {
        "white": h.get("White"), "black": h.get("Black"), "white_elo": h.get("WhiteElo"),
        "black_elo": h.get("BlackElo"), "result": h.get("Result"), "date": h.get("Date"),
        "time_control": h.get("TimeControl"), "termination": h.get("Termination"),
        "eco": h.get("ECO"), "opening": opening, "link": h.get("Link") or h.get("Site"),
    }.items() if v not in (None, "", "?")}


def player_color(game: chess.pgn.Game, username: str | None, color: str | None) -> chess.Color:
    if username:
        u = username.strip().lower()
        if game.headers.get("White", "").lower() == u:
            return chess.WHITE
        if game.headers.get("Black", "").lower() == u:
            return chess.BLACK
    return chess.BLACK if (color or "").lower().startswith("b") else chess.WHITE


def _increment(tc: str | None) -> float:
    try:
        return float(tc.split("+")[1]) if tc and "+" in tc else 0.0
    except ValueError:
        return 0.0


# ---------- main entry point ----------

def analyse_game(engine: Engine, game: chess.pgn.Game, depth: int = 16,
                 username: str | None = None, color: str | None = None, progress=None) -> dict:
    """progress(stage, done, total) is called as work proceeds (optional)."""
    progress = progress or (lambda *a: None)
    board = game.board()
    nodes = list(game.mainline())
    if not nodes:
        raise ValueError("That game has no moves.")
    me = player_color(game, username, color)
    inc = _increment(game.headers.get("TimeControl"))

    # 1. Evaluate every position (start + after each move)
    boards = [board.copy()]
    for node in nodes:
        board.push(node.move)
        boards.append(board.copy())
    evals = []
    for k, b in enumerate(boards):
        evals.append(evaluate(engine, b, depth, POSITION_TIME))
        progress("positions", k + 1, len(boards))
    rechecked: set[int] = set()

    def judge(i: int, node):
        before_b = boards[i]
        mover = before_b.turn
        before, after = evals[i], evals[i + 1]
        w_before = before.win_white if mover == chess.WHITE else 100 - before.win_white
        w_after = after.win_white if mover == chess.WHITE else 100 - after.win_white
        best = before.pv[0] if before.pv else None
        was_best = best == node.move
        loss = 0.0 if was_best else max(0.0, w_before - w_after)
        return mover, before, after, w_before, w_after, best, was_best, loss, classify(loss, was_best, before, after, mover)

    # 2. Judge every move
    moves, last_clock = [], {chess.WHITE: None, chess.BLACK: None}
    for i, node in enumerate(nodes):
        before_b, after_b = boards[i], boards[i + 1]
        mover, before, after, w_before, w_after, best, was_best, loss, label = judge(i, node)
        if label in ("inaccuracy", "mistake", "blunder"):
            # Double-check before accusing: sacrifices often look bad at normal depth.
            for j in (i, i + 1):
                if j not in rechecked:
                    evals[j] = evaluate(engine, boards[j], depth + 6, RECHECK_TIME)
                    rechecked.add(j)
                    progress("rechecks", len(rechecked), None)
            mover, before, after, w_before, w_after, best, was_best, loss, label = judge(i, node)

        clock = node.clock()
        spent = None
        if clock is not None and last_clock[mover] is not None:
            spent = round(max(0.0, last_clock[mover] - clock + inc), 1)
        if clock is not None:
            last_clock[mover] = clock

        mv = {
            "ply": i + 1,
            "move_number": before_b.fullmove_number,
            "color": "white" if mover == chess.WHITE else "black",
            "san": before_b.san(node.move),
            "uci": node.move.uci(),
            "fen_before": before_b.fen(),
            "fen_after": after_b.fen(),
            "eval_after": fmt_eval(after),
            "cp_white_after": max(-1000, min(1000, after.cp_white)),
            "win_white_after": round(after.win_white, 1),
            "win_loss": round(loss, 1),
            "accuracy": round(move_accuracy(w_before, w_after) if not was_best else 100.0, 1),
            "label": label,
            "phase": phase(before_b),
            "best_san": before_b.san(best) if best else None,
            "best_uci": best.uci() if best else None,
            "clock": clock,
            "time_spent": spent,
        }
        if label in ("inaccuracy", "mistake", "blunder"):
            mv["facts"] = moment_facts(before_b, after_b, node.move, before, after, mover,
                                       baseline_b=boards[i - 1] if i > 0 else None)
        moves.append(mv)

    # 3. Summaries
    def side_stats(c: str) -> dict:
        ms = [m for m in moves if m["color"] == c]
        accs = [max(m["accuracy"], 1.0) for m in ms]
        arith = sum(accs) / len(accs) if accs else 0
        harm = len(accs) / sum(1 / a for a in accs) if accs else 0
        return {
            "accuracy": round((arith + harm) / 2, 1),  # approximation of Lichess' blend
            "inaccuracies": sum(m["label"] == "inaccuracy" for m in ms),
            "mistakes": sum(m["label"] == "mistake" for m in ms),
            "blunders": sum(m["label"] == "blunder" for m in ms),
        }

    my_color = "white" if me == chess.WHITE else "black"
    key = sorted([m for m in moves if m["color"] == my_color and m["label"] in ("mistake", "blunder", "inaccuracy")],
                 key=lambda m: -m["win_loss"])[:6]
    opp_gifts = sorted([m for m in moves if m["color"] != my_color and m["label"] in ("mistake", "blunder")],
                       key=lambda m: -m["win_loss"])[:3]

    return {
        "headers": game_headers(game),
        "player_color": my_color,
        "engine": engine.name,
        "depth": depth,
        "start_fen": boards[0].fen(),
        "final_fen": boards[-1].fen(),
        "start_win_white": round(evals[0].win_white, 1),
        "moves": moves,
        "summary": {"white": side_stats("white"), "black": side_stats("black")},
        "key_moments": [m["ply"] for m in sorted(key, key=lambda m: m["ply"])],
        "missed_chances": [m["ply"] for m in sorted(opp_gifts, key=lambda m: m["ply"])],
    }


def moment_facts(before_b: chess.Board, after_b: chess.Board, move: chess.Move,
                 before: PositionEval, after: PositionEval, mover: chess.Color,
                 baseline_b: chess.Board | None = None) -> dict:
    """Concrete, checkable facts about a bad move, so explanations stay grounded."""
    sign = 1 if mover == chess.WHITE else -1
    facts: dict = {
        "eval_before": fmt_eval(before),
        "eval_after": fmt_eval(after),
        "best_line": line_san(before_b, before.pv, 6),
        "refutation": line_san(after_b, after.pv, 6),  # opponent's best reply line
        "tags": [],
    }
    baseline_b = baseline_b or before_b
    # Material is compared 4 plies ahead on both lines (played move + 3 replies vs. best line),
    # and against the position before the opponent's last move, so recaptures don't count as "wins".
    played_end = play_line(after_b, after.pv, 3)
    best_end = play_line(before_b, before.pv, 4)
    lost = material_diff(best_end, mover) - material_diff(played_end, mover)
    if lost >= 2:
        facts["tags"].append("loses_material")
        facts["material_lost_vs_best"] = lost

    # What the opponent's best reply does
    if after.pv:
        reply = after.pv[0]
        if after_b.is_capture(reply):
            victim = after_b.piece_at(reply.to_square)
            if victim is None and after_b.is_en_passant(reply):
                victim = chess.Piece(chess.PAWN, mover)
            if victim:
                facts["opponent_reply_captures"] = f"{PIECE_NAME[victim.piece_type]} on {chess.square_name(reply.to_square)}"
                if PIECE_VALUE[victim.piece_type] >= 3 and lost >= 2:
                    facts["tags"].append("hung_piece")
        nb = after_b.copy()
        nb.push(reply)
        forks = forked_targets(nb, reply.to_square)
        if forks:
            facts["opponent_reply_attacks"] = forks
        if len(forks) >= 2:
            facts["tags"].append("allowed_fork")
            facts["fork_targets"] = forks
        if nb.is_check():
            facts["tags"].append("reply_is_check")
    if after.mate_white is not None and after.mate_white * sign < 0:
        facts["tags"].append("allowed_mate")
        facts["mate_in"] = abs(after.mate_white)

    # What the best move would have achieved
    if before.pv:
        gain = material_diff(best_end, mover) - material_diff(baseline_b, mover)
        if gain >= 2:
            facts["tags"].append("missed_material_win")
            facts["material_missed"] = gain
        if before.mate_white is not None and before.mate_white * sign > 0:
            facts["tags"].append("missed_mate")
            facts["mate_in"] = before.mate_white * sign
        best = before.pv[0]
        if before_b.gives_check(best):
            facts["tags"].append("best_was_check")
        if before_b.is_capture(best):
            facts["tags"].append("best_was_capture")

    # Was the moved piece itself left hanging?
    moved = after_b.piece_at(move.to_square)
    if moved and after_b.is_attacked_by(not mover, move.to_square) and not after_b.is_attacked_by(mover, move.to_square) \
            and PIECE_VALUE[moved.piece_type] >= 3:
        facts["tags"].append("moved_piece_undefended")
    return facts
