import { describe, expect, it } from "vitest";
import {
  initialState,
  plan,
  recordGate,
  taskItems,
  unchecked,
  type State,
} from "../src/planner.js";
import { Log, of, opts, spawns } from "./log.js";

const ROOT = "websites-shop";
const B = (n: number) => `${ROOT}-build-${n}`;

/** A root whose design stage is done and gated: the next plan splits tasks.md. */
function built(md: string, extra = {}) {
  const log = new Log()
    .task(ROOT, "Shop")
    .status(`${ROOT}-design`, "awaiting-review", "done", "reviewer-1");
  const o = opts({ tasksMd: { [ROOT]: md }, ...extra });
  const a = plan(initialState(), log.events, o);
  const b = plan(recordGate(a.state, `${ROOT}-design`, true), log.events, o);
  return { log, o, state: b.state, first: b };
}
const names = (a: ReturnType<typeof plan>["actions"]) =>
  spawns(a).map((x) => x.thread);
const four = "- [ ] 1. a\n- [ ] 2. b\n- [ ] 3. c\n- [ ] 4. d\n";
const done = (log: Log, n: number) =>
  log.status(B(n), "awaiting-review", "done", "reviewer-1");

describe("maxAgents cap", () => {
  it("spawns only maxAgents, defers the rest with one NOTE, releases oldest first", () => {
    const { log, o, state, first } = built(four, { maxAgents: 2 });
    expect(names(first.actions)).toEqual([B(1), B(2)]);
    const notes = of(first.actions, "note").filter((n) =>
      /free agent slot/.test(n.text),
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]?.thread).toBe(B(3));

    // Nothing is lost or repeated across quiet steps.
    let st: State = state;
    for (let i = 0; i < 3; i++) {
      const r = plan(st, log.events, o);
      st = r.state;
      expect(r.actions).toEqual([]);
    }
    expect(st.deferred.map((d) => d.thread)).toEqual([B(3)]);

    done(log, 1);
    const c = plan(st, log.events, o);
    expect(names(c.actions)).toEqual([B(3)]);
    // build-4 was waiting on the stage limit; it now queues behind the cap, with its own NOTE.
    expect(c.state.deferred.map((d) => d.thread)).toEqual([B(4)]);
    expect(
      of(c.actions, "note").filter((n) => /free agent slot/.test(n.text)),
    ).toHaveLength(1);

    done(log, 2);
    expect(names(plan(c.state, log.events, o).actions)).toEqual([B(4)]);
  });

  it("a respawn past the cap is deferred too, and a thread's own agent takes no extra slot", () => {
    const { log, o, state } = built("- [ ] 1. a\n- [ ] 2. b\n", {
      maxAgents: 2,
    });
    log.expired(B(1));
    const r = plan(state, log.events, o);
    // build-1 replaces its own dead agent: still 2 agents.
    expect(names(r.actions)).toEqual([B(1)]);
    const full = built("- [ ] 1. a\n- [ ] 2. b\n- [ ] 3. c\n", {
      maxAgents: 2,
    });
    full.log.expired(B(3));
    const d = plan(full.state, full.log.events, full.o);
    expect(names(d.actions)).toEqual([]);
    expect(d.state.deferred[0]).toMatchObject({ thread: B(3), resume: true });
  });

  it("agents of finished threads free their slot", () => {
    const { log, o, state } = built("- [ ] 1. a\n- [ ] 2. b\n- [ ] 3. c\n", {
      maxAgents: 1,
    });
    done(log, 1);
    expect(names(plan(state, log.events, o).actions)).toEqual([B(2)]);
  });
});

describe("(after: N) dependencies", () => {
  it("parses paren and bare forms, case-insensitively, and strips them from the text", () => {
    const md =
      "- [ ] 1. a\n- [ ] 2. b (after: 1)\n- [ ] 3. c After: 1,2\n- [x] 4. d (after: 1)\n- [ ] 5. e (AFTER: 2 , 3).\n";
    expect(taskItems(md).map((i) => i.after)).toEqual([
      [],
      [1],
      [1, 2],
      [1],
      [2, 3],
    ]);
    expect(unchecked(md)).toEqual(["a", "b", "c", "e"]);
  });

  it("a sub-thread waits until its dependencies are done", () => {
    const md =
      "- [ ] 1. a\n- [ ] 2. b (after: 1)\n- [ ] 3. c after: 1,2\n- [ ] 4. d\n";
    const { log, o, state, first } = built(md);
    expect(names(first.actions)).toEqual([B(1), B(4)]);
    expect(of(first.actions, "open").map((a) => a.text)).toContain("build: b");
    done(log, 1);
    const b = plan(state, log.events, o);
    expect(names(b.actions)).toEqual([B(2)]);
    done(log, 2);
    expect(names(plan(b.state, log.events, o).actions)).toEqual([B(3)]);
  });

  it("an unknown dependency is ignored with one NOTE; a checked one is satisfied silently", () => {
    const u = built("- [ ] 1. a\n- [ ] 2. b (after: 9)\n");
    expect(names(u.first.actions)).toEqual([B(1), B(2)]);
    expect(
      of(u.first.actions, "note").filter((n) => /do not exist/.test(n.text)),
    ).toHaveLength(1);
    const c = built("- [x] 1. a\n- [ ] 2. b (after: 1)\n");
    expect(names(c.first.actions)).toEqual([B(1)]);
    expect(
      of(c.first.actions, "note").some((n) => /do not exist/.test(n.text)),
    ).toBe(false);
  });

  it("a cycle escalates once instead of waiting forever", () => {
    const { log, o, state, first } = built(
      "- [ ] 1. a (after: 2)\n- [ ] 2. b (after: 1)\n",
    );
    expect(names(first.actions)).toEqual([]);
    expect(of(first.actions, "escalate")).toHaveLength(1);
    expect(of(first.actions, "escalate")[0]?.thread).toBe(ROOT);
    const again = plan(state, log.events, o);
    expect(of(again.actions, "escalate")).toEqual([]);
  });

  it("no after: keeps the old behaviour (3 at a time)", () => {
    expect(names(built(four).first.actions)).toEqual([B(1), B(2), B(3)]);
  });
});

describe("dead agent respawn", () => {
  const T = "slides-pitch-outline";
  const start = (status?: "running") => {
    const log = new Log().task("slides-pitch", "Deck");
    if (status) log.status(T, "pending", status);
    const o = opts();
    return { log, o, state: plan(initialState(), log.events, o).state };
  };
  const gone = (o: ReturnType<typeof opts>) => ({
    ...o,
    dead: { [T]: "4242" },
  });

  for (const status of ["running", undefined] as const)
    it(`respawns once with a NOTE (${status ?? "ACKed, never running"}), then at most MAX_RESPAWNS`, () => {
      const { log, o, state } = start(status);
      const r = plan(state, log.events, gone(o));
      expect(spawns(r.actions)).toMatchObject([{ thread: T, resume: true }]);
      expect(of(r.actions, "note").map((n) => n.text)).toContain(
        "agent 4242 is gone, respawning",
      );
      const r2 = plan(r.state, log.events, gone(o));
      expect(spawns(r2.actions)).toHaveLength(1);
      const r3 = plan(r2.state, log.events, gone(o));
      expect(spawns(r3.actions)).toHaveLength(0);
      expect(of(r3.actions, "escalate")).toHaveLength(1);
    });

  it("an agent that ACKed, posted a NOTE and left a pending thread is not respawned: one ??? instead", () => {
    const { log, o, state } = start();
    const h = state.live[T]!.handle;
    log.ack(T, h).post("NOTE", T, h, "No merge EVIDENCE has risen yet.");
    const r = plan(state, log.events, gone(o));
    expect(spawns(r.actions)).toEqual([]);
    const esc = of(r.actions, "escalate");
    expect(esc).toHaveLength(1);
    expect(esc[0]?.text).toContain("No merge EVIDENCE has risen yet.");
    // Asked once only.
    expect(of(plan(r.state, log.events, gone(o)).actions, "escalate")).toEqual(
      [],
    );
  });

  it("an agent that signed off with a NOTE on a running thread is not respawned: one ???", () => {
    const { log, o, state } = start("running");
    const h = state.live[T]!.handle;
    log
      .ack(T, h)
      .post("NOTE", T, h, "The gate door is missing. Stopping here.");
    const r = plan(state, log.events, gone(o));
    expect(spawns(r.actions)).toEqual([]);
    expect(of(r.actions, "escalate")[0]?.text).toContain(
      "gate door is missing",
    );
  });

  it("a running agent whose last post is not a sign-off is still respawned", () => {
    const { log, o, state } = start("running");
    const h = state.live[T]!.handle;
    log.ack(T, h).post("ASK", T, h, "which colour?");
    expect(spawns(plan(state, log.events, gone(o)).actions)).toHaveLength(1);
  });

  it("with no NOTE of its own, the ??? quotes the server's refusal", () => {
    const { log, o, state } = start("running");
    log.status(T, "running", "awaiting-review", state.live[T]!.handle);
    // The reviewer the moderator started for awaiting-review is the agent that dies.
    const st = plan(state, log.events, o).state;
    const rh = st.live[T]!.handle;
    log
      .ack(T, rh)
      .post("ASK", T, rh, "pass?")
      .post(
        "NOTE",
        T,
        "server",
        "ACCESS DENIED: done: missing precondition gate",
      );
    const r = plan(st, log.events, gone(o));
    expect(spawns(r.actions)).toEqual([]);
    expect(of(r.actions, "escalate")[0]?.text).toContain(
      "missing precondition gate",
    );
  });

  it("an agent that ACKed and died silently is still respawned", () => {
    const { log, o, state } = start();
    log.ack(T, state.live[T]!.handle);
    expect(spawns(plan(state, log.events, gone(o)).actions)).toHaveLength(1);
  });

  it("an alive agent, a done thread and a blocked thread cause nothing", () => {
    const { log, o, state } = start("running");
    const acts = (x: typeof o) =>
      plan(state, log.events, x).actions.filter((a) => a.type !== "cursor");
    expect(acts(o)).toEqual([]);
    log.status(T, "running", "blocked");
    expect(acts(gone(o))).toEqual([]);
    log.status(T, "blocked", "done", "reviewer-1");
    expect(spawns(acts(gone(o)))).toEqual([]);
  });

  it("a crash event and a dead agent in the same step give one spawn", () => {
    const { log, o, state } = start("running");
    log.expired(T);
    expect(spawns(plan(state, log.events, gone(o)).actions)).toHaveLength(1);
  });

  it("a later lease expiry after a dead-agent respawn starts no duplicate while the new agent runs", () => {
    const { log, o, state } = start("running");
    const revived = plan(state, log.events, gone(o));
    expect(spawns(revived.actions)).toHaveLength(1);
    // The old agent's lease runs out later; the replacement (same thread) is alive.
    log.expired(T);
    const later = plan(revived.state, log.events, { ...o, alive: [T] });
    expect(spawns(later.actions)).toEqual([]);
    expect(of(later.actions, "note").map((n) => n.text)).toContain(
      "lease expired, but its agent still runs: not respawning",
    );
    // Without a live agent the crash path still respawns.
    const crashed = plan(revived.state, log.events, o);
    expect(spawns(crashed.actions)).toHaveLength(1);
  });

  it("a dead agent's respawn still respects the cap", () => {
    const { log, o, state } = start("running");
    const r = plan(state, log.events, { ...gone(o), maxAgents: 1 });
    expect(spawns(r.actions)).toHaveLength(1);
  });
});
