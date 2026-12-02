"""moderator-step as a Kiro Crew SCRIPT cron: no model turn on a quiet tick.

Each tick runs `moderator step` (plain Node: reads the BBS log, plans, posts). Only when the
step prints Kiro Crew calls (spawn_run, spawn_steer, learn_add) are they made, here, through
ctx.call_tool, and each spawn is confirmed with `moderator agent`. A quiet tick ends in Skip(),
so it costs no credits; only the board agents a spawn starts spend any.
"""
import json
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gy  # noqa: E402

from kiro_crew.cron_script import Report, Skip  # noqa: E402

CORE = "kirocrew-core"
# A Kiro Crew agent id as spawn_run prints it, e.g. "a0d6f90b5f690575 (graveyard-builder)".
AGENT_ID = re.compile(r"\b([0-9a-f]{16})\b")


def moderator(args, timeout=240):
    """Run one `moderator <args>` from the BBS checkout; (exit code, stdout, stderr)."""
    cwd, argv = gy.command(["moderator", *args])
    p = subprocess.run(
        argv, cwd=cwd, env=gy.bbs_env(["moderator", *args]),
        capture_output=True, text=True, timeout=timeout,
    )
    return p.returncode, p.stdout, p.stderr


def parse_step(out):
    """The JSON object `moderator step` prints last (it may log lines before it)."""
    start = out.find("{")
    if start < 0:
        raise ValueError("moderator step printed no JSON")
    return json.loads(out[start:])


def make_calls(ctx, calls):
    """Make each crew call; confirm spawns. Returns short lines for the report."""
    done = []
    spawns = [c for c in calls if c.get("tool") == "spawn_run"]
    for c in calls:
        if c.get("tool") in ("spawn_steer", "learn_add"):
            ctx.call_tool(CORE, c["tool"], c.get("args", {}))
            done.append(f"{c['tool']} {c.get('handle') or ''}".strip())
    for c in spawns:
        out = ctx.call_tool(CORE, "spawn_run", c.get("args", {}))
        m = AGENT_ID.search(out or "")
        if not m:
            # Not confirmed: the next step re-sends it with a fresh token.
            done.append(f"spawn {c.get('handle')} refused: {(out or '')[:160]}")
            continue
        moderator(["agent", c["thread"], m.group(1), "--handle", c["handle"]], timeout=60)
        done.append(f"spawn {c.get('handle')} on {c.get('thread')} = {m.group(1)}")
    return done


def run(ctx):
    code, out, err = moderator(["step"])
    if code != 0:
        raise Report(f"Graveyard moderator step failed ({code}): {(err or out).strip()[:400]}")
    r = parse_step(out)
    calls, errors = r.get("crew_calls") or [], r.get("errors") or []
    if not calls and not errors:
        raise Skip()
    lines = make_calls(ctx, calls) + [f"error: {e}" for e in errors]
    raise Report("Graveyard moderator: " + "; ".join(lines))
