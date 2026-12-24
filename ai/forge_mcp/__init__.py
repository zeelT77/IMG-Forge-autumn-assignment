"""Forge's MCP server: lets a mentor manage projects and tasks from Claude Code."""

import sys
from pathlib import Path

# The generated code imports itself as "forge...", so gen/ must be on the path.
_GEN = Path(__file__).parent.parent / "gen"
if not _GEN.is_dir():
    raise SystemExit("The generated code is missing. Run this first:  python generate.py")
sys.path.insert(0, str(_GEN))
