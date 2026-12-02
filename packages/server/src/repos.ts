/**
 * Per-task target repos. Trust boundary: `input` is text the Sysop typed in the new-task form, so
 * every value is validated here and reaches git/gh only as an argv element (never a shell).
 * GitHub is optional: without a signed-in `gh` a new repo stays local and the task still opens.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";
import type { TaskRepo } from "@graveyard/core";
import type { RepoMode } from "./boards.js";
import type { Config } from "./config.js";
import { run } from "./worktree.js";

export type RepoResult =
  | { ok: true; repo: TaskRepo; notes: string[] }
  | { ok: false; message: string; hint: string };

const bad = (message: string, hint: string): RepoResult => ({
  ok: false,
  message,
  hint,
});

const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const GITHUB_URL =
  /^https:\/\/github\.com\/([A-Za-z0-9._-]{1,100})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/;
const IDENT = [
  "-c",
  "user.name=graveyard",
  "-c",
  "user.email=graveyard@localhost",
];

export const validName = (n: string): boolean =>
  NAME.test(n) && n !== "." && n !== "..";

export const projectsDirOf = (config: Config): string =>
  config.projectsDir ??
  process.env["GRAVEYARD_PROJECTS"] ??
  join(homedir(), "graveyard-projects");

/** `gh` is on PATH and signed in (it honours GH_TOKEN), and the config does not turn GitHub off. */
export async function ghReady(config: Config, cwd: string): Promise<boolean> {
  if (config.github === "off") return false;
  return (await run("gh", ["auth", "status"], cwd, 15_000)).code === 0;
}

/** The part of the task text before " — " (the form's title), on one line. */
const titleOf = (text: string): string =>
  (text.split(" — ")[0] ?? text).split("\n")[0]!.trim().slice(0, 200);

/** `input` is the form's repo field. Creates or locates the checkout; never throws. */
export async function resolveRepo(
  config: Config,
  mode: Exclude<RepoMode, "none">,
  input: string,
  text: string,
): Promise<RepoResult> {
  const value = input.trim();
  if (mode === "new") return newRepo(config, value, text);
  if (GITHUB_URL.test(value)) return githubRepo(config, value);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || value.startsWith("git@"))
    return bad(
      `${value} is not a GitHub repo URL`,
      "Use https://github.com/<owner>/<repo> or an absolute local path.",
    );
  return pathRepo(value);
}

async function pathRepo(raw: string): Promise<RepoResult> {
  if (!raw || raw.includes("\0") || !isAbsolute(raw))
    return bad(
      "the repo must be an absolute path or a GitHub URL",
      "Example: /Users/me/code/app or https://github.com/me/app.",
    );
  const dir = normalize(raw).replace(/(.)\/+$/, "$1");
  if (!existsSync(dir))
    return bad(
      `${dir} does not exist`,
      "Give a git repo that is on this machine.",
    );
  const head = await run("git", ["rev-parse", "--verify", "HEAD"], dir, 15_000);
  if (head.code !== 0)
    return bad(
      `${dir} is not a git repo with a commit`,
      "Run git init and make one commit there first.",
    );
  return { ok: true, repo: { kind: "path", dir }, notes: [] };
}

async function newRepo(
  config: Config,
  name: string,
  text: string,
): Promise<RepoResult> {
  if (!validName(name))
    return bad(
      `'${name}' is not a usable repo name`,
      "Use 1-100 letters, digits, '.', '_' or '-'.",
    );
  const root = projectsDirOf(config);
  const dir = join(root, name);
  if (existsSync(dir))
    return bad(`${dir} already exists`, "Pick another repo name.");
  const gh = await ghReady(config, config.repo);
  if (
    gh &&
    (await run("gh", ["repo", "view", name], config.repo, 30_000)).code === 0
  )
    return bad(
      `a GitHub repo named ${name} already exists`,
      "Pick another repo name.",
    );
  const notes: string[] = [];
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "README.md"), `# ${titleOf(text) || name}\n`);
    for (const args of [
      ["init", "-b", "main"],
      ["add", "README.md"],
      [...IDENT, "commit", "-m", "Initial commit"],
    ]) {
      const r = await run("git", args, dir, 30_000);
      if (r.code !== 0) throw new Error(`git ${args.at(-1)}: ${r.out.trim()}`);
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true }); // we just made it: it did not exist before
    return bad(
      `could not create ${dir}: ${e instanceof Error ? e.message : String(e)}`,
      "Check git is installed and the projects folder is writable.",
    );
  }
  if (!gh) {
    notes.push(
      `Repo ${name} is local only (${dir}): GitHub is off, or gh is missing or not signed in.`,
    );
  } else {
    const r = await run(
      "gh",
      [
        "repo",
        "create",
        name,
        `--${config.githubVisibility}`,
        "--source",
        dir,
        "--remote",
        "origin",
        "--push",
      ],
      dir,
      120_000,
    );
    notes.push(
      r.code === 0
        ? `Repo ${name} is at ${dir} and on GitHub (${config.githubVisibility}).`
        : `Repo ${name} is local only (${dir}): gh repo create failed: ${r.out.trim().slice(0, 300)}`,
    );
  }
  return { ok: true, repo: { kind: "new", dir, name }, notes };
}

const same = (a: string, b: string): boolean => {
  const n = (u: string) =>
    u
      .trim()
      .replace(/^git@github\.com:/, "https://github.com/")
      .replace(/(\.git)?\/?$/, "")
      .toLowerCase();
  return n(a) === n(b);
};

async function githubRepo(config: Config, url: string): Promise<RepoResult> {
  const m = GITHUB_URL.exec(url)!;
  const [owner, repo] = [m[1]!, m[2]!];
  if (repo === "." || repo === ".." || owner === "." || owner === "..")
    return bad(
      `${url} is not a GitHub repo URL`,
      "Use https://github.com/<owner>/<repo>.",
    );
  // GitHub names are case-insensitive: O/R and o/r are one repo, so they share one clone
  // (on a case-sensitive disk, "R" and "r" would otherwise be two folders and two clones).
  const clean = `https://github.com/${owner}/${repo}`.toLowerCase();
  const dir = join(projectsDirOf(config), repo.toLowerCase());
  if (existsSync(dir)) {
    const o = await run("git", ["remote", "get-url", "origin"], dir, 15_000);
    if (o.code === 0 && same(o.out, clean))
      return { ok: true, repo: { kind: "github", dir, url: clean }, notes: [] };
    return bad(
      `${dir} already exists and is not a clone of ${clean}`,
      "Move or remove that folder, then try again.",
    );
  }
  mkdirSync(projectsDirOf(config), { recursive: true });
  const gh = await ghReady(config, config.repo);
  const r = gh
    ? await run(
        "gh",
        ["repo", "clone", `${owner}/${repo}`, dir],
        config.repo,
        300_000,
      )
    : await run(
        "git",
        ["clone", "--", `${clean}.git`, dir],
        config.repo,
        300_000,
      );
  if (r.code !== 0)
    return bad(
      `could not clone ${clean}: ${r.out.trim().slice(0, 300)}`,
      gh
        ? "Check the repo exists and gh can read it."
        : "Check the URL, or sign in with gh auth login.",
    );
  return { ok: true, repo: { kind: "github", dir, url: clean }, notes: [] };
}
