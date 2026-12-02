import { describe, expect, it } from "vitest";
import { Session } from "../src/session.js";
import { GUEST_FLASH, GUEST_GREETING, PRIVATE_MSG } from "../src/state.js";
import {
  fakeSource,
  plain,
  settle,
  stateOf,
  T0,
  threeThreads,
} from "./helpers.js";

const DOWN = "\x1b[B";

const start = (me?: string) => {
  const f = fakeSource({ ...stateOf(threeThreads()), ...(me ? { me } : {}) });
  const out: string[] = [];
  const s = new Session({
    source: f.src,
    write: (x) => out.push(x),
    reducedMotion: true,
    now: () => T0,
  });
  const screen = () => plain(out.at(-1) ?? "");
  s.paint();
  return { ...f, s, screen };
};

describe("guest mode (spec 04 R4.9)", () => {
  it("login says Guest in the title and greets the guest, not 'Welcome back'", () => {
    const t = start("guest");
    expect(t.screen()).toContain("GRAVEYARD BBS · Guest");
    expect(t.screen()).toContain(GUEST_GREETING);
    expect(t.screen()).not.toContain("Welcome back");
  });

  it("N on the login and on a thread list sends nothing and flashes", async () => {
    const t = start("guest");
    t.s.key("n");
    expect(t.screen()).toContain(GUEST_FLASH);
    t.s.key("x"); // another key clears the flash and moves on
    t.s.key("N");
    await settle();
    expect(t.screen()).toContain(GUEST_FLASH);
    expect(t.acts).toEqual([]);
  });

  it("R on a task and X on the thread screen send nothing and flash", async () => {
    const t = start("guest");
    t.s.key("x"); // login -> tree
    t.s.key(DOWN);
    t.s.key("R");
    expect(t.screen()).toContain(GUEST_FLASH);
    expect(t.screen()).not.toContain("Reply to");
    t.s.key("\r"); // open the thread
    t.s.key("X");
    await settle();
    expect(t.screen()).toContain(GUEST_FLASH);
    expect(t.screen()).not.toContain("N new task");
    expect(t.acts).toEqual([]);
  });

  it("browsing keys still work", () => {
    const t = start("guest");
    t.s.key("x");
    t.s.key("b");
    expect(t.screen()).not.toContain(GUEST_FLASH);
    expect(t.screen()).toContain("boards");
  });

  it("token mode is unchanged: greeting, N opens the form, R opens the prompt", () => {
    const t = start("judge");
    expect(t.screen()).toContain("Welcome back, Judge.");
    expect(t.screen()).not.toContain("Guest");
    t.s.key("x");
    t.s.key(DOWN);
    t.s.key("R");
    expect(t.screen()).toContain("Reply to");
    expect(t.acts).toEqual([]);
  });

  it("the private message names the Sysop and the #token link", () => {
    expect(PRIVATE_MSG).toBe(
      "🔒 This BBS is private. Ask the Sysop for your own login link: it ends in #token=…",
    );
  });
});
