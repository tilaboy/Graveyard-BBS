"""Checks app/bin/moderator_cron.py with a fake kiro_crew.cron_script and a fake moderator.
Run by app.test.ts: python3 moderator_cron_check.py <repo root>. Prints OK on success."""
import json
import sys
import types
from pathlib import Path

root = Path(sys.argv[1])


class Skip(Exception):
    pass


class Report(Exception):
    pass


fake = types.ModuleType("kiro_crew.cron_script")
fake.Skip, fake.Report = Skip, Report
sys.modules["kiro_crew"] = types.ModuleType("kiro_crew")
sys.modules["kiro_crew.cron_script"] = fake
sys.path.insert(0, str(root / "app" / "bin"))
import moderator_cron as mc  # noqa: E402

runs = []


def fake_moderator(step_out):
    def f(args, timeout=240):
        runs.append(args)
        if args[0] == "step":
            return 0, "log line\n" + json.dumps(step_out), ""
        return 0, "ok", ""
    return f


class Ctx:
    def __init__(self, answers):
        self.calls, self.answers = [], answers

    def call_tool(self, server, tool, args):
        self.calls.append((server, tool, args))
        return self.answers.get(tool, "")


# 1. Quiet tick: Skip, no tool calls.
mc.moderator = fake_moderator({"crew_calls": [], "errors": [], "actions": 0})
ctx = Ctx({})
try:
    mc.run(ctx)
    raise SystemExit("quiet tick did not Skip")
except Skip:
    pass
assert ctx.calls == [], ctx.calls

# 2. A spawn: spawn_run made with the exact args, then confirmed with `moderator agent`.
runs.clear()
call = {"tool": "spawn_run", "args": {"task": "T", "agent": "graveyard-builder"},
        "thread": "arcade-x", "handle": "builder-1"}
mc.moderator = fake_moderator({"crew_calls": [call], "errors": [], "actions": 1})
ctx = Ctx({"spawn_run": "Queued 1 subagent(s):\n  0123456789abcdef (graveyard-builder): x"})
try:
    mc.run(ctx)
    raise SystemExit("spawn tick did not Report")
except Report as r:
    assert "0123456789abcdef" in str(r), r
assert ctx.calls == [("kirocrew-core", "spawn_run", call["args"])], ctx.calls
assert ["agent", "arcade-x", "0123456789abcdef", "--handle", "builder-1"] in runs, runs

# 3. A refused spawn is not confirmed (the next step re-sends it).
runs.clear()
ctx = Ctx({"spawn_run": "Error: refused"})
try:
    mc.run(ctx)
except Report as r:
    assert "refused" in str(r), r
assert not any(a[0] == "agent" for a in runs), runs

# 4. A failing step reports instead of crashing.
mc.moderator = lambda args, timeout=240: (1, "", "GRAVEYARD_TOKEN is not set")
try:
    mc.run(Ctx({}))
except Report as r:
    assert "GRAVEYARD_TOKEN" in str(r), r
print("OK")
