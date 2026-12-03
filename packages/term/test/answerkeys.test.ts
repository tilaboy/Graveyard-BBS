import { describe, expect, it } from "vitest";
import { Session } from "../src/session.js";
import {
  actors,
  fakeSource,
  plain,
  settle,
  stateOf,
  T0,
  threeThreads,
  World,
} from "./helpers.js";

const ASK = { type: "answer", thread: "websites-landing" };

const twoAsks = () => {
  const w = threeThreads();
  w.start("arcade-ghost", actors.b2, "Ghost game");
  w.must({
    type: "post",
    actor: actors.b2,
    thread_id: "arcade-ghost",
    kind: "ASK",
    body: { text: "Pac or ghost?" },
  });
  return w;
};

const start = (w: World, me?: string) => {
  const f = fakeSource({ ...stateOf(w), ...(me ? { me } : {}) });
  const out: string[] = [];
  const s = new Session({
    source: f.src,
    write: (x) => out.push(x),
    reducedMotion: true,
    now: () => T0,
  });
  s.paint();
  return { ...f, s, screen: () => plain(out.at(-1) ?? "") };
};

/** Move the tree cursor onto a task row. */
const onTask = (t: ReturnType<typeof start>, thread: string) => {
  t.s.key("x");
  for (let i = 0; i < 30 && !t.screen().includes(`▶ `); i++) t.s.key("\x1b[B");
  for (let i = 0; i < 30; i++) {
    const line =
      t
        .screen()
        .split("\n")
        .find((l) => l.includes("▶ ")) ?? "";
    if (line.includes(thread === "websites-landing" ? "Haunted" : "Small door"))
      return;
    t.s.key("\x1b[B");
  }
};

describe("answer keys (spec 04 R4.10)", () => {
  it("R on the tree on an ASK row opens the Answer prompt; Enter answers", async () => {
    const t = start(threeThreads());
    onTask(t, "websites-landing");
    t.s.key("r");
    expect(t.screen()).toContain("Answer websites-landing> ");
    t.s.key("A\r");
    await settle();
    expect(t.acts).toEqual([{ ...ASK, ask: expect.any(String), text: "A" }]);
  });

  it("R on a row without an ASK opens a reply; P there flashes", () => {
    const t = start(threeThreads());
    onTask(t, "arcade-snake");
    t.s.key("p");
    expect(t.screen()).toContain("No open ASK on this thread.");
    t.s.key("r");
    expect(t.screen()).toContain("Reply to arcade-snake:");
    expect(t.acts).toEqual([]);
  });

  it("P on the tree on an ASK row approves", async () => {
    const t = start(threeThreads());
    onTask(t, "websites-landing");
    t.s.key("p");
    await settle();
    expect(t.acts).toEqual([
      { type: "approve", thread: "websites-landing", ask: expect.any(String) },
    ]);
  });

  it("A does nothing; N on the thread screen opens a new task", async () => {
    const t = start(threeThreads());
    t.s.key("xs\r"); // sysop -> thread
    t.s.key("a");
    expect(t.screen()).not.toContain("Answer");
    t.s.key("n");
    expect(t.screen()).toContain("New task");
    expect(t.acts).toEqual([]);
  });

  it("! jumps to the oldest ASK, then the next one; none flashes", async () => {
    const t = start(twoAsks());
    t.s.key("b"); // not on a screen with... login any key first
    t.s.key("!");
    expect(t.screen()).toContain("Answer websites-landing> ");
    t.s.key("\x1b");
    t.s.key("!");
    expect(t.screen()).toContain("Answer arcade-ghost> ");
    t.s.key("ok\r");
    await settle();
    expect(t.acts[0]).toMatchObject({ thread: "arcade-ghost", text: "ok" });
    const none = start(new World());
    none.s.key("x");
    none.s.key("!");
    expect(none.screen()).toContain("No questions waiting.");
  });

  it("banner shows the count, hides at 0 and for guests", () => {
    const two = start(twoAsks());
    expect(two.screen()).toContain("🧟 2 need you · ! answer");
    expect(start(new World()).screen()).not.toContain("need you");
    expect(start(twoAsks(), "guest").screen()).not.toContain("need you");
  });

  it("guest: R, P and ! send nothing", async () => {
    const t = start(threeThreads(), "guest");
    t.s.key("x");
    for (const k of ["r", "p", "!"]) {
      t.s.key(k);
      t.s.key("x");
    }
    t.s.key("!");
    await settle();
    expect(t.acts).toEqual([]);
    expect(t.screen()).not.toContain("Answer");
  });

  it("help line shows R answer · P approve on an ASK row and stays under 100 columns", () => {
    const t = start(threeThreads());
    onTask(t, "websites-landing");
    expect(t.screen()).toContain("R answer · P approve");
    expect(t.screen()).not.toContain("…");
  });
});
