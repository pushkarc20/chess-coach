"""Load settings from a .env file in the project folder (if present) before anything else.

Values already set in the shell win over the file. No extra package needed.
"""
import os
from pathlib import Path

_env = Path(__file__).resolve().parent.parent / ".env"
if _env.exists():
    for _line in _env.read_text().splitlines():
        _line = _line.strip()
        if not _line or _line.startswith("#") or "=" not in _line:
            continue
        _key, _val = _line.split("=", 1)
        _val = _val.strip().strip('"').strip("'")
        if _val and not os.environ.get(_key.strip()):
            os.environ[_key.strip()] = _val
