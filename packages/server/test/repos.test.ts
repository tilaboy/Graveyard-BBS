import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Actor } from "@graveyard/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseEvidence, SERVER, type Service } from "../src/commands.js";
import { defaultDoors, runDoor } from "../src/doors/index.js";
import { readTreeDownload } from "../src/files.js";
import { validName } from "../src/repos.js";
import { buildTools, callTool } from "../src/tools.js";
import { repoOf } from "../src/worktree.js";
import { makeEnv, startServer } from "./helpers.js";

const sysop = { handle: "sysop", role: "sysop" } as const;
const reviewer: Actor = { handle: "rv", role: "reviewer" };
const tools = buildTools();
const doors = defaultDoors();

/**
 * PATH holds only `git` (and a fake `gh` when asked): the real gh is never reachable, so no test
 * can touch GitHub. The fake logs its argv and emulates `repo create/clone` with local bare repos.
 */
const FAKE_GH = `#!/bin/sh
printf '%s\\t' "$@" >> "$FAKE_GH_LOG"; echo >> "$FAKE_GH_LOG"
case "$1 $2" in
  "auth status") exit "\${FAKE_GH_AUTH:-0}" ;;
  "repo view") [ "$3" = "$FAKE_GH_EXISTS" ] && exit 0; exit 1 ;;
  "repo create")
    name="$3"; src=""
    while [ $# -gt 0 ]; do [ "$1" = "--source" ] && src="$2"; shift; done
    git init -q --bare "$FAKE_GH_REMOTES/$name.git"
    git -C "$src" remote add origin "$FAKE_GH_REMOTES/$name.git"
    git -C "$src" push -q -u origin main ;;
  "repo clone")
    git clone -q "$FAKE_GH_UPSTREAM" "$4" || exit 1
    git -C "$4" remote set-url origin "https://github.com/$3"
    git -C "$4" remote set-url --push origin "$FAKE_GH_UPSTREAM" ;;
  "pr create") echo "https://github.com/o/r/pull/7" ;;
  *) exit 1 ;;
esac
`;

let savedPath: string | undefined;
let work: string;
let log: string;
const ghCalls = (): string[][] =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split("\t").slice(0, -1))
    : [];

/** `withGh`: a signed-in fake gh on PATH; otherwise no gh at all. */
function sandbox(withGh: boolean) {
  const bin = join(work, "bin");
  mkdirSync(bin, { recursive: true });
  const git = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  if (!existsSync(join(bin, "git"))) symlinkSync(git, join(bin, "git"));
  if (withGh) {
    writeFileSync(join(bin, "gh"), FAKE_GH);
    chmodSync(join(bin, "gh"), 0o755);
  }
  process.env["PATH"] = bin;
}

beforeEach(() => {
  savedPath = process.env["PATH"];
  work = mkdtempSync(join(tmpdir(), "gy-repos-"));
  log = join(work, "gh.log");
  mkdirSync(join(work, "remotes"));
  process.env["FAKE_GH_LOG"] = log;
  process.env["FAKE_GH_REMOTES"] = join(work, "remotes");
  delete process.env["FAKE_GH_EXISTS"];
  delete process.env["FAKE_GH_AUTH"];
});
afterEach(() => {
  process.env["PATH"] = savedPath;
});

function setup(over: Parameters<typeof makeEnv>[0] = {}) {
  const projects = join(work, "projects");
  const env = makeEnv({ projectsDir: projects, github: "auto", ...over });
  const svc = env.open();
  const create = (args: Record<string, unknown>) =>
    callTool(tools, { svc, doors, actor: sysop }, "bbs_create_task", {
      text: "Space Snake — a game",
      ...args,
    });
  return { env, svc, projects, create };
}

const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", a, { cwd, encoding: "utf8" }).trim();

function localRepo(dir: string, commit = true): string {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  if (commit) {
    writeFileSync(join(dir, "a.txt"), "a");
    git(dir, "add", ".");
    git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a");
  }
  return dir;
}

const code = (r: { ok: boolean; error?: { code: string } }) =>
  r.ok ? "ok" : r.error?.code;

describe("repo name validation", () => {
  it("accepts 1-100 of letters, digits . _ - and not . or ..", () => {
    for (const n of ["snake", "My_Repo-2.0", "a", "x".repeat(100)])
      expect(validName(n)).toBe(true);
    for (const n of [
      "",
      ".",
      "..",
      "a b",
      "a/b",
      "../x",
      "x;rm",
      "$(id)",
      "é",
      "x".repeat(101),
    ])
      expect(validName(n)).toBe(false);
  });
});

describe("new repo (#arcade, #websites)", () => {
  it("without gh: a local repo with README and one commit; a NOTE says it is local only", async () => {
    sandbox(false);
    const { svc, projects, create } = setup();
    const r = await create({ thread_id: "arcade-snake", repo: "snake" });
    expect(r.ok).toBe(true);
    const dir = join(projects, "snake");
    expect(readFileSync(join(dir, "README.md"), "utf8")).toContain(
      "# Space Snake",
    );
    expect(git(dir, "log", "--format=%an %s")).toBe("graveyard Initial commit");
    expect(git(dir, "branch", "--show-current")).toBe("main");
    expect(svc.p.tasks["arcade-snake"]!.repo).toEqual({
      kind: "new",
      dir,
      name: "snake",
    });
    expect(
      svc.p.tasks["arcade-snake"]!.posts.some(
        (p) => p.type === "NOTE" && /local only/.test(p.text),
      ),
    ).toBe(true);
  });

  it("refuses bad names and an existing folder, and leaves no task behind", async () => {
    sandbox(false);
    const { svc, projects, create } = setup();
    mkdirSync(join(projects, "taken"), { recursive: true });
    for (const repo of ["", "a b", "..", "../x", "x;y", "taken"]) {
      const r = await create({ thread_id: "arcade-bad", repo });
      expect(code(r)).toBe("BAD_REPO");
    }
    expect(svc.p.tasks["arcade-bad"]).toBeUndefined();
    expect(existsSync(join(projects, "x"))).toBe(false);
  });

  it("with a signed-in gh: refuses a name that exists on GitHub, else creates a private repo and pushes", async () => {
    sandbox(true);
    process.env["FAKE_GH_EXISTS"] = "dup";
    const { create, projects } = setup();
    const dup = await create({ thread_id: "arcade-dup", repo: "dup" });
    expect(code(dup)).toBe("BAD_REPO");
    expect(existsSync(join(projects, "dup"))).toBe(false);
    const ok = await create({ thread_id: "arcade-snake", repo: "snake" });
    expect(ok.ok).toBe(true);
    const calls = ghCalls();
    expect(calls).toContainEqual(["repo", "view", "snake"]);
    expect(calls).toContainEqual([
      "repo",
      "create",
      "snake",
      "--private",
      "--source",
      join(projects, "snake"),
      "--remote",
      "origin",
      "--push",
    ]);
    expect(
      git(join(work, "remotes", "snake.git"), "rev-parse", "--verify", "main"),
    ).toMatch(/^[0-9a-f]{40}$/);
  });

  it("githubVisibility is passed through; github=off never calls gh", async () => {
    sandbox(true);
    const pub = setup({ githubVisibility: "public" });
    await pub.create({ thread_id: "arcade-a", repo: "pubrepo" });
    expect(ghCalls().find((c) => c[1] === "create")).toContain("--public");
    const before = ghCalls().length;
    const off = setup({ github: "off", projectsDir: join(work, "p2") });
    const r = await off.create({ thread_id: "arcade-b", repo: "offrepo" });
    expect(r.ok).toBe(true);
    expect(ghCalls().length).toBe(before);
  });

  it("gh signed out counts as unavailable: local only, task still opens", async () => {
    sandbox(true);
    process.env["FAKE_GH_AUTH"] = "1";
    const { create, svc } = setup();
    expect((await create({ thread_id: "arcade-x", repo: "xrepo" })).ok).toBe(
      true,
    );
    expect(ghCalls().every((c) => c[0] === "auth")).toBe(true);
    expect(svc.p.tasks["arcade-x"]).toBeDefined();
  });
});

describe("existing repo (#bugfix)", () => {
  it("a local path must be absolute, exist and be a git repo with a commit", async () => {
    sandbox(false);
    const { svc, create } = setup();
    const good = localRepo(join(work, "good"));
    const empty = localRepo(join(work, "empty"), false);
    const plain = join(work, "plain");
    mkdirSync(plain);
    for (const repo of ["rel/path", join(work, "nope"), plain, empty]) {
      expect(code(await create({ thread_id: "bugfix-a", repo }))).toBe(
        "BAD_REPO",
      );
    }
    expect((await create({ thread_id: "bugfix-a", repo: good })).ok).toBe(true);
    expect(svc.p.tasks["bugfix-a"]!.repo).toEqual({ kind: "path", dir: good });
  });

  it("rejects look-alike URLs", async () => {
    sandbox(true);
    const { create } = setup();
    for (const repo of [
      "http://github.com/o/r",
      "https://github.com/o",
      "https://github.com/o/r/issues/1",
      "https://github.com.evil.io/o/r",
      "https://github.com/o/r;touch x",
      "https://github.com/../r",
      "git@github.com:o/r.git",
      "ssh://git@github.com/o/r",
    ])
      expect(code(await create({ thread_id: "bugfix-u", repo }))).toBe(
        "BAD_REPO",
      );
    expect(ghCalls().some((c) => c[1] === "clone")).toBe(false);
  });

  it("clones a GitHub URL with gh into the projects folder and reuses the clone", async () => {
    sandbox(true);
    const upstream = localRepo(join(work, "upstream"));
    process.env["FAKE_GH_UPSTREAM"] = upstream;
    const { svc, create, projects } = setup();
    const url = "https://github.com/o/r.git";
    expect((await create({ thread_id: "bugfix-one", repo: url })).ok).toBe(
      true,
    );
    const dir = join(projects, "r");
    expect(svc.p.tasks["bugfix-one"]!.repo).toEqual({
      kind: "github",
      dir,
      url: "https://github.com/o/r",
    });
    expect(ghCalls()).toContainEqual(["repo", "clone", "o/r", dir]);
    expect(existsSync(join(dir, "a.txt"))).toBe(true);
    // Same URL again: no second clone.
    expect(
      (
        await create({
          thread_id: "bugfix-two",
          repo: "https://github.com/O/R",
        })
      ).ok,
    ).toBe(true);
    expect(ghCalls().filter((c) => c[1] === "clone")).toHaveLength(1);
    // A different repo with the same folder name is refused.
    expect(
      code(
        await create({
          thread_id: "bugfix-three",
          repo: "https://github.com/x/r",
        }),
      ),
    ).toBe("BAD_REPO");
  });

  it("a board without a repo mode takes no repo; no repo field keeps the old behaviour", async () => {
    sandbox(false);
    const { svc, create, env } = setup();
    expect(code(await create({ thread_id: "slides-a", repo: "x" }))).toBe(
      "BAD_REPO",
    );
    expect((await create({ thread_id: "slides-a" })).ok).toBe(true);
    expect((await create({ thread_id: "bugfix-legacy" })).ok).toBe(true);
    expect(svc.p.tasks["bugfix-legacy"]!.repo).toBeUndefined();
    expect(repoOf(svc.p.tasks, "bugfix-legacy", env.config.repo)).toBe(
      env.config.repo,
    );
  });
});

describe("worktrees and git_merge in the task's repo", () => {
  async function opened(svc: Service, id: string): Promise<string> {
    svc.exec({ type: "issue_packet", actor: SERVER, thread_id: id });
    svc.exec({
      type: "ack",
      actor: reviewer,
      thread_id: id,
      packet_id: svc.p.tasks[id]!.packet!,
    });
    svc.exec({
      type: "set_status",
      actor: reviewer,
      thread_id: id,
      to: "running",
      gate_ok: false,
    });
    // any door makes the worktree; run_tests is harmless here
    await runDoor(svc, doors, reviewer, id, "run_tests", {});
    return join(svc.config.dataDir, "wt", id);
  }
  const commit = (wt: string) => {
    writeFileSync(join(wt, "fix.txt"), "fix\n");
    git(wt, "add", ".");
    git(
      wt,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-qm",
      "fix",
    );
  };
  const merge = async (svc: Service, id: string) => {
    svc.exec({ type: "claim", actor: reviewer, thread_id: id, lock: "merge" });
    const token = svc.p.locks["merge"]!.holder!.token;
    return runDoor(svc, doors, reviewer, id, "git_merge", {
      lock_token: token,
    });
  };

  it("the worktree is made from the task's repo, and a legacy task still uses config.repo", async () => {
    sandbox(false);
    const { svc, projects, create, env } = setup();
    await create({ thread_id: "arcade-snake", repo: "snake" });
    await create({ thread_id: "bugfix-old" });
    svc.p.tasks["arcade-snake"]!.owner = "rv";
    svc.p.tasks["bugfix-old"]!.owner = "rv";
    const wt = await opened(svc, "arcade-snake");
    expect(git(wt, "branch", "--show-current")).toBe("gy/arcade-snake");
    expect(existsSync(join(wt, "README.md"))).toBe(true);
    expect(git(join(projects, "snake"), "branch", "--list", "gy/*")).toContain(
      "gy/arcade-snake",
    );
    expect(git(env.config.repo, "branch", "--list", "gy/arcade-snake")).toBe(
      "",
    );
    const old = await opened(svc, "bugfix-old");
    expect(git(env.config.repo, "branch", "--list", "gy/bugfix-old")).toContain(
      "gy/bugfix-old",
    );
    expect(existsSync(old)).toBe(true);
  });

  it("new repo: merges gy/<root> into main of the task repo and pushes main to origin", async () => {
    sandbox(true);
    const { svc, projects, create, env } = setup();
    await create({ thread_id: "arcade-snake", repo: "snake" });
    svc.p.tasks["arcade-snake"]!.owner = "rv";
    commit(await opened(svc, "arcade-snake"));
    const r = await merge(svc, "arcade-snake");
    expect(r.ok && r.value.exit_code).toBe(0);
    const dir = join(projects, "snake");
    expect(existsSync(join(dir, "fix.txt"))).toBe(true);
    expect(existsSync(join(env.config.repo, "fix.txt"))).toBe(false);
    const remote = join(work, "remotes", "snake.git");
    expect(git(remote, "rev-parse", "main")).toBe(
      git(dir, "rev-parse", "main"),
    );
  });

  it("new repo without an origin: merge only, no push attempt", async () => {
    sandbox(false);
    const { svc, create, projects } = setup();
    await create({ thread_id: "arcade-snake", repo: "snake" });
    svc.p.tasks["arcade-snake"]!.owner = "rv";
    commit(await opened(svc, "arcade-snake"));
    const r = await merge(svc, "arcade-snake");
    expect(r.ok && r.value.exit_code).toBe(0);
    expect(existsSync(join(projects, "snake", "fix.txt"))).toBe(true);
  });

  it("github repo: pushes gy/<root>, opens a PR, leaves main alone; the URL is in the EVIDENCE", async () => {
    sandbox(true);
    const upstream = join(work, "upstream.git");
    const seed = localRepo(join(work, "seed"));
    execFileSync("git", ["clone", "-q", "--bare", seed, upstream]);
    process.env["FAKE_GH_UPSTREAM"] = upstream;
    const { svc, create, projects } = setup();
    await create({
      thread_id: "bugfix-fix",
      text: "Fix the crash — on start",
      repo: "https://github.com/o/r",
    });
    svc.p.tasks["bugfix-fix"]!.owner = "rv";
    const dir = join(projects, "r");
    const mainBefore = git(dir, "rev-parse", "main");
    commit(await opened(svc, "bugfix-fix"));
    const r = await merge(svc, "bugfix-fix");
    expect(r.ok && r.value.exit_code).toBe(0);
    expect(git(dir, "rev-parse", "main")).toBe(mainBefore);
    expect(existsSync(join(dir, "fix.txt"))).toBe(false);
    expect(git(upstream, "rev-parse", "--verify", "gy/bugfix-fix")).toMatch(
      /^[0-9a-f]{40}$/,
    );
    expect(git(upstream, "rev-parse", "main")).toBe(mainBefore);
    const pr = ghCalls().find((c) => c[0] === "pr" && c[1] === "create")!;
    expect(pr.slice(0, 8)).toEqual([
      "pr",
      "create",
      "--head",
      "gy/bugfix-fix",
      "--base",
      "main",
      "--title",
      "Fix the crash",
    ]);
    expect(pr[8]).toBe("--body");
    expect(readFileSync(log, "utf8")).toContain(
      "Graveyard BBS thread: bugfix-fix",
    );
    const ev = parseEvidence(
      svc.p.tasks["bugfix-fix"]!.posts.filter((p) => p.type === "EVIDENCE").at(
        -1,
      )!.text,
    )!;
    expect(ev.extra["pr_url"]).toBe("https://github.com/o/r/pull/7");
  });
});

describe("downloads", () => {
  function tree() {
    const wt = mkdtempSync(join(tmpdir(), "gy-dl-"));
    mkdirSync(join(wt, "decks/a"), { recursive: true });
    writeFileSync(join(wt, "decks/a/slides.md"), "# hi");
    writeFileSync(join(wt, "pic.png"), Buffer.from([137, 80, 0, 255]));
    writeFileSync(join(wt, ".env"), "S=1");
    const outside = mkdtempSync(join(tmpdir(), "gy-out-"));
    writeFileSync(join(outside, "loot"), "x");
    symlinkSync(join(outside, "loot"), join(wt, "link"));
    return wt;
  }
  it("returns binary bytes and refuses traversal, absolute paths, secrets and symlinks out", () => {
    const wt = tree();
    const bin = readTreeDownload(wt, "pic.png");
    expect(bin.ok && [...bin.body]).toEqual([137, 80, 0, 255]);
    for (const p of ["../x", "/etc/passwd", ".env", "link", "decks"])
      expect(readTreeDownload(wt, p).ok).toBe(false);
  });

  it("GET /api/download/:thread sends an attachment; needs a token and a known thread", async () => {
    sandbox(false);
    const { env, svc } = setup();
    const tok = svc.store.addCaller("sysop-dl", "sysop");
    svc.exec({
      type: "create_task",
      actor: sysop,
      thread_id: "slides-deck",
      text: "Deck",
    });
    const wt = join(env.config.dataDir, "wt", "slides-deck");
    mkdirSync(join(wt, "decks/a"), { recursive: true });
    writeFileSync(join(wt, "decks/a/slides.md"), "# hi");
    const server = await startServer({ svc, port: 0 });
    try {
      const url = (p: string) =>
        `${server.url}/api/download/slides-deck?path=${encodeURIComponent(p)}`;
      const ok = await fetch(url("decks/a/slides.md"), {
        headers: { authorization: `Bearer ${tok}` },
      });
      expect(ok.status).toBe(200);
      expect(ok.headers.get("content-disposition")).toContain(
        'attachment; filename="slides.md"',
      );
      expect(await ok.text()).toBe("# hi");
      expect(
        (await fetch(`${url("decks/a/slides.md")}&token=${tok}`)).status,
      ).toBe(200);
      expect((await fetch(url("decks/a/slides.md"))).status).toBe(401);
      const trav = await fetch(url("../../etc/passwd"), {
        headers: { authorization: `Bearer ${tok}` },
      });
      expect(trav.status).toBe(403);
    } finally {
      await server.close();
    }
  });
});
