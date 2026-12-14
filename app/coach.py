"""The coaching layer: turns engine facts into explanations pitched at the
player's rating, using Claude through the Anthropic API.

Without an ANTHROPIC_API_KEY it falls back to a simple template ("demo mode")
so the rest of the app can be used and tested for free.
"""
from __future__ import annotations

import json
import os

MODEL = os.environ.get("COACH_MODEL", "claude-sonnet-5-5")


def level_guide(rating: int | None) -> str:
    r = rating or 1000
    if r < 800:
        return ("a beginner (under 800). Use very plain words, no notation-heavy lines, one idea per moment. "
                "Focus on not leaving pieces undefended and spotting checks.")
    if r < 1400:
        return (f"an improving club player (about {r}). Plain language, at most one short line of moves per moment. "
                "Focus on blunder-checking (checks, captures, threats), loose pieces, forks/pins, and basic opening principles. "
                "Avoid deep positional concepts and long engine variations.")
    if r < 1800:
        return (f"an intermediate player (about {r}). You may mention plans, pawn structure and short concrete lines.")
    return f"an advanced player (about {r}). Be concise and concrete; deeper lines and positional nuance are fine."


SYSTEM = """You are a warm, honest chess coach reviewing a student's game.
You are given ENGINE FACTS computed by Stockfish. Treat them as ground truth.
Rules:
- Never invent moves, lines, or evaluations. Only use moves that appear in the facts (best_line, refutation, best move).
- Do not try to calculate variations yourself; explain the idea behind the engine's lines.
- Explain *why* a move was bad in human terms (what it allowed, what it ignored), then the thinking habit that would have prevented it.
- Pitch everything at the student's level. Short sentences. No jargon unless you explain it.
- Evaluations like +1.5 mean White is better by about a pawn and a half; M2 means a forced mate in 2.
- Be encouraging but don't sugar-coat. Mention good things only if they are real.
Answer only with JSON matching the requested schema."""

GAME_TOOL = {
    "name": "game_review",
    "description": "Structured coaching review of one game.",
    "input_schema": {
        "type": "object",
        "properties": {
            "headline": {"type": "string", "description": "One sentence: the single most important lesson from this game."},
            "story": {"type": "string", "description": "2-3 sentences on how the game went, from the student's side."},
            "moments": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "ply": {"type": "integer"},
                        "title": {"type": "string", "description": "3-6 words, e.g. 'The knight was left loose'"},
                        "what_happened": {"type": "string", "description": "What the move allowed or missed, 1-3 sentences."},
                        "better": {"type": "string", "description": "The better move and its idea, 1-2 sentences."},
                        "habit": {"type": "string", "description": "A short thinking habit that prevents this mistake."},
                    },
                    "required": ["ply", "title", "what_happened", "better", "habit"],
                },
            },
            "opponent_gifts": {
                "type": "array",
                "items": {"type": "object", "properties": {"ply": {"type": "integer"}, "note": {"type": "string"}},
                          "required": ["ply", "note"]},
                "description": "Opponent mistakes the student could have punished, if any.",
            },
            "practice": {"type": "array", "items": {"type": "string"}, "description": "2-3 specific things to practise."},
        },
        "required": ["headline", "story", "moments", "practice"],
    },
}

PATTERN_TOOL = {
    "name": "pattern_report",
    "description": "Improvement plan across many games: exactly three ideas tied to evidence.",
    "input_schema": {
        "type": "object",
        "properties": {
            "headline": {"type": "string", "description": "One sentence: the single change that would save the student the most points."},
            "confidence": {"type": "string", "description": "One sentence on how much to trust this plan given how many games it is based on."},
            "ideas": {
                "type": "array", "description": "Exactly 3 improvement ideas, most valuable first.",
                "items": {"type": "object", "properties": {
                    "title": {"type": "string", "description": "3-7 words, e.g. 'Check for loose pieces before moving'"},
                    "evidence": {"type": "string", "description": "Why: cite the numbers from the statistics that show this."},
                    "practice": {"type": "string", "description": "What to do this week to improve it: concrete and doable."},
                    "watch_for": {"type": "string", "description": "What to look for in the next games to know it is working."}},
                    "required": ["title", "evidence", "practice", "watch_for"]},
            },
            "strengths": {"type": "array", "items": {"type": "string"}, "description": "1-3 real strengths shown by the numbers, if any."},
        },
        "required": ["headline", "confidence", "ideas", "strengths"],
    },
}


def _client():
    key = os.environ.get("ANTHROPIC_API_KEY")
    if not key:
        return None
    import anthropic
    return anthropic.Anthropic(api_key=key)


def coach_available() -> bool:
    return bool(os.environ.get("ANTHROPIC_API_KEY"))


def _moment_payload(m: dict) -> dict:
    f = m.get("facts", {})
    return {
        "ply": m["ply"], "move": f"{m['move_number']}{'.' if m['color'] == 'white' else '...'} {m['san']}",
        "label": m["label"], "phase": m["phase"], "best_move": m["best_san"],
        "eval_before": f.get("eval_before"), "eval_after": f.get("eval_after"),
        "best_line": " ".join(f.get("best_line", [])), "opponent_best_reply_line": " ".join(f.get("refutation", [])),
        **{k: v for k, v in f.items() if k not in ("best_line", "refutation", "eval_before", "eval_after")},
        "fen_before": m["fen_before"],
        "clock_left_s": m["clock"], "time_spent_s": m["time_spent"],
    }


def build_game_prompt(analysis: dict, rating: int | None) -> str:
    me = analysis["player_color"]
    by_ply = {m["ply"]: m for m in analysis["moves"]}
    moves_text = " ".join(
        (f"{m['move_number']}. " if m["color"] == "white" else "") + m["san"] for m in analysis["moves"])
    data = {
        "student_plays": me,
        "game": analysis["headers"],
        "moves": moves_text,
        "accuracy": analysis["summary"],
        "student_key_moments": [_moment_payload(by_ply[p]) for p in analysis["key_moments"]],
        "opponent_mistakes": [_moment_payload(by_ply[p]) for p in analysis["missed_chances"]],
    }
    return (f"The student is {level_guide(rating)}\n\nENGINE FACTS (JSON):\n{json.dumps(data, indent=1)}\n\n"
            "Write the review. Cover every student key moment (most important first is fine). "
            "If there are no key moments, say what went well.")


def _strict(schema: dict) -> dict:
    """Structured outputs need additionalProperties: false and every property required, on every object."""
    if schema.get("type") == "object":
        schema["additionalProperties"] = False
        schema["required"] = list(schema.get("properties", {}))
        for v in schema.get("properties", {}).values():
            _strict(v)
    elif schema.get("type") == "array" and isinstance(schema.get("items"), dict):
        _strict(schema["items"])
    return schema


def _call(tool: dict, prompt: str, max_tokens: int = 6000) -> dict:
    """Ask Claude for JSON matching `tool["input_schema"]` using structured outputs.
    (Newer models reject forced tool use, so we don't use tools here.)"""
    client = _client()
    schema = _strict(json.loads(json.dumps(tool["input_schema"])))
    resp = client.messages.create(
        model=MODEL, max_tokens=max_tokens, system=SYSTEM,
        messages=[{"role": "user", "content": prompt}],
        # sent via extra_body so it works with any version of the anthropic package
        extra_body={"output_config": {"format": {"type": "json_schema", "schema": schema}}},
    )
    if resp.stop_reason == "max_tokens":
        raise RuntimeError("The review was cut off (max_tokens). Try again or raise max_tokens in coach.py.")
    if resp.stop_reason == "refusal":
        raise RuntimeError("The model declined to write this review.")
    text = next((b.text for b in resp.content if b.type == "text"), None)
    if not text:
        raise RuntimeError("The coach did not return a review.")
    out = json.loads(text)
    out["_usage"] = {"input_tokens": resp.usage.input_tokens, "output_tokens": resp.usage.output_tokens, "model": MODEL}
    return out


def review_game(analysis: dict, rating: int | None = None) -> dict:
    if not coach_available():
        return demo_review(analysis)
    return _call(GAME_TOOL, build_game_prompt(analysis, rating))


def review_patterns(stats: dict, rating: int | None = None) -> dict:
    if not coach_available():
        return demo_patterns(stats)
    n = stats["games"]
    prompt = (f"The student is {level_guide(rating)}\n\nSTATISTICS ACROSS THEIR RECENT GAMES (JSON, computed by Stockfish analysis):\n"
              f"{json.dumps(stats, indent=1)}\n\nWrite an improvement plan with exactly 3 ideas, ranked by how many points each would save. "
              "Each idea must rest on numbers that appear above; never invent statistics. The `clock` section shows how they use their time "
              "(think time, error rate by think time, time trouble); use time management only if those numbers show a problem. "
              f"This plan is based on {n} game{'' if n == 1 else 's'}: with fewer than 5 games, say plainly in `confidence` that the evidence is thin "
              "and frame the ideas as things to test, not conclusions.")
    return _call(PATTERN_TOOL, prompt, 5000)


# ---------- demo mode (no API key): plain templates from the engine facts ----------

TAG_TEXT = {
    "allowed_mate": "This allowed a forced checkmate.",
    "hung_piece": "This left a piece where it could simply be taken.",
    "allowed_fork": "This allowed a fork (one piece attacking two of yours).",
    "loses_material": "This loses material by force.",
    "missed_mate": "You had a forced checkmate here.",
    "missed_material_win": "You had a way to win material here.",
}


def demo_review(analysis: dict) -> dict:
    by_ply = {m["ply"]: m for m in analysis["moves"]}
    moments = []
    for p in analysis["key_moments"]:
        m = by_ply[p]
        f = m.get("facts", {})
        tags = [TAG_TEXT[t] for t in f.get("tags", []) if t in TAG_TEXT]
        reply = f.get("refutation", [])
        moments.append({
            "ply": p,
            "title": m["label"].capitalize(),
            "what_happened": (" ".join(tags) or "This made your position worse.")
                             + (f" The opponent's best answer starts {' '.join(reply[:3])}." if reply else ""),
            "better": f"{m['best_san']} was stronger" + (f" (line: {' '.join(f.get('best_line', [])[:4])})." if f.get("best_line") else "."),
            "habit": "Before moving, check: what are my opponent's checks, captures and threats after this move?",
        })
    me = analysis["player_color"]
    s = analysis["summary"][me]
    return {
        "headline": f"Demo mode — add an ANTHROPIC_API_KEY for real coaching. "
                    f"You made {s['blunders']} blunder(s) and {s['mistakes']} mistake(s).",
        "story": f"Your accuracy was {s['accuracy']}%.",
        "moments": moments,
        "opponent_gifts": [{"ply": p, "note": f"Your opponent erred here; {by_ply[p + 1]['san'] if p + 1 in by_ply else 'the reply'} "
                                              f"was played, best was {by_ply[p+1]['best_san'] if p + 1 in by_ply else '?'}."}
                           for p in analysis["missed_chances"]],
        "practice": ["Blunder-check every move: checks, captures, threats.", "Do 10 tactics puzzles a day."],
        "_demo": True,
    }


def demo_patterns(stats: dict) -> dict:
    ideas = [{"title": e["label"], "evidence": f"{e['count']} times in {stats['games']} games.",
              "practice": "Practise this theme in puzzles.", "watch_for": "Whether it happens less often in your next games."}
             for e in stats["error_types"][:3]]
    return {"headline": "Demo mode — add an ANTHROPIC_API_KEY for a real improvement plan.",
            "confidence": f"Based on {stats['games']} games.", "ideas": ideas, "strengths": [], "_demo": True}
