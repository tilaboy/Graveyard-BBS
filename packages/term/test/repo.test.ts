import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Session, type Effect } from "../src/session.js";
import { BOARD_REPO } from "../src/state.js";
import {
  actors,
  World,
  fakeSource,
  plain,
  settle,
  stateOf,
  T0,
  threeThreads,
} from "./helpers.js";
import type { ActResult } from "../src/source.js";

const STEERING = resolve(import.meta.dirname, "../../../.kiro/steering/boards");

const start = (reply: ActResult = { ok: true }) => {
  const f = fakeSource(stateOf(threeThreads()), reply);
  const out: string[] = [];
  const effects: Effect[] = [];
  const src = {
    ...f.src,
    downloadUrl: (t: string, p: string) => `http://x/dl/${t}?path=${p}`,
  };
  const s = new Session({
    source: src,
    write: (x) => out.push(x),
    reducedMotion: true,
    now: () => T0,
    effect: (e) => effects.push(e),
  });
  return { ...f, s, effects, screen: () => plain(out.at(-1) ?? "") };
};

describe("board repo modes", () => {
  it("match the `repo:` line of each board steering file", () => {
    for (const f of readdirSync(STEERING).filter((x) => x.endsWith(".md"))) {
      const mode = /^repo:\s*(\w+)\s*$/m.exec(
        readFileSync(resolve(STEERING, f), "utf8"),
      )?.[1];
      expect(BOARD_REPO[f.slice(0, -3) as keyof typeof BOARD_REPO]).toBe(mode);
    }
  });
});

describe("new-task form: Repo field", () => {
  it("#arcade shows Repo, prefilled from the title until edited", () => {
    const { s, screen } = start();
    s.key("xna\tSpace Snake");
    expect(screen()).toContain("Repo");
    expect(s.view.form?.repo).toBe("space-snake");
    s.key("\t\x7f\x7fe"); // Repo: edit the name
    s.key("\x1b[Z\x1b[Z\t"); // back to Title...
    s.key("!");
    expect(s.view.form?.repo).toBe("space-snae"); // no longer follows the title
  });
  it("#bugfix starts empty with a hint and refuses an empty repo on the field", async () => {
    const { s, acts, screen } = start();
    s.key("xnb\tCrash on start\t");
    expect(s.view.form?.field).toBe("repo");
    expect(screen()).toContain("path or GitHub URL");
    s.key("\x13");
    await settle();
    expect(acts).toEqual([]);
    expect(s.view.form?.error?.field).toBe("repo");
    s.key("/work/app\x13");
    await settle();
    expect(acts).toEqual([
      {
        type: "createTask",
        thread: "bugfix-crash-on-start",
        text: "Crash on start",
        repo: "/work/app",
      },
    ]);
  });
  it("#slides and #media have no Repo field and send none", async () => {
    const { s, acts, screen } = start();
    s.key("xns\tDeck");
    expect(screen()).not.toContain("Repo");
    s.key("\x13");
    await settle();
    expect(acts[0]).toEqual({
      type: "createTask",
      thread: "slides-deck",
      text: "Deck",
    });
  });
  it("a bad repo name is caught before sending", async () => {
    const { s, acts } = start();
    s.key("xna\tSnake\t");
    for (let i = 0; i < 5; i++) s.key("\x7f");
    s.key("a b\x13");
    await settle();
    expect(acts).toEqual([]);
    expect(s.view.form?.error?.field).toBe("repo");
  });
  it("a server BAD_REPO refusal reopens the form with the message on Repo", async () => {
    const { s, screen } = start({
      ok: false,
      error: {
        code: "BAD_REPO",
        message: "/nope does not exist",
        hint: "Give a repo.",
        voice: "v",
      },
    });
    s.key("xnb\tBug\t/nope\x13");
    await settle();
    expect(s.view.form?.field).toBe("repo");
    expect(screen()).toContain("/nope does not exist");
  });
});

describe("download key", () => {
  it("D in the picker and in the file viewer opens the download URL", async () => {
    const w = new World();
    w.start("arcade-deck", actors.b1, "Deck");
    w.must({
      type: "post",
      actor: actors.b1,
      thread_id: "arcade-deck",
      kind: "MILESTONE",
      body: { text: "Built decks/deck/slides.md and decks/deck/index.html." },
    });
    const f = fakeSource(
      stateOf(w),
      { ok: true },
      {
        "decks/deck/slides.md": {
          kind: "file",
          path: "decks/deck/slides.md",
          text: "# hi",
        },
      },
    );
    const effects: Effect[] = [];
    const s = new Session({
      source: { ...f.src, downloadUrl: (t, p) => `http://x/dl/${t}?path=${p}` },
      write: () => undefined,
      reducedMotion: true,
      now: () => T0,
      effect: (e) => effects.push(e),
    });
    s.key("x");
    s.key("\x1b[B\x1b[C\x1b[B\x1b[B\x1b[B"); // board, task, unfold, down to the MILESTONE
    s.key("o");
    s.key("d"); // first path in the picker
    const urls = () =>
      effects.flatMap((e) => (e.kind === "open" ? [e.url] : []));
    expect(urls()).toEqual([
      "http://x/dl/arcade-deck?path=decks/deck/slides.md",
    ]);
    s.key("\r");
    await settle();
    s.key("d"); // in the viewer
    expect(urls()).toHaveLength(2);
  });
});
