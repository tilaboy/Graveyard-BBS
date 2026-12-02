import { z } from "zod";
import { repoOf, rootOf, run } from "../worktree.js";
import { defineDoor } from "./types.js";

const IDENT = [
  "-c",
  "user.name=graveyard",
  "-c",
  "user.email=graveyard@localhost",
];

/**
 * R4.3: ships the top task's shared branch `gy/<root>` (every stage and split thread commits
 * there). It runs in the task's repo, not the root worktree: that worktree has `gy/<root>`
 * checked out, so main cannot be merged into there.
 * - GitHub task (a clone of someone else's repo): main is never touched. The branch is pushed and a
 *   pull request opened; its URL goes into the EVIDENCE `extra`.
 * - Otherwise `gy/<root>` is merged into the branch checked out there (main); for a new repo
 *   with an `origin`, main is pushed afterwards (a failed push is logged, the merge stands).
 * The `merge` fencing token is checked by the runner; runDoor refuses split build threads.
 */
export const gitMerge = defineDoor({
  name: "git_merge",
  lock: "merge",
  argsSchema: z.object({}),
  async run(ctx) {
    const { tasks } = ctx.svc.p;
    const root = rootOf(tasks, ctx.thread_id);
    const branch = `gy/${root}`;
    const repo = repoOf(tasks, ctx.thread_id, ctx.svc.config.repo);
    const task = tasks[root];
    if (task?.repo?.kind === "github") return openPr(ctx, repo, branch, root);

    const r = await run(
      "git",
      [...IDENT, "merge", "--no-ff", "-m", `merge ${branch}`, branch],
      repo,
    );
    let log = r.out;
    if (r.code === 0 && task?.repo?.kind === "new") {
      const origin = await run(
        "git",
        ["remote", "get-url", "origin"],
        repo,
        15_000,
      );
      if (origin.code === 0) {
        const p = await run("git", ["push", "origin", "main"], repo);
        log += `\ngit push origin main: exit ${p.code}\n${p.out}`;
      }
    }
    return { exitCode: r.code, log, extra: { branch } };
  },
});

async function openPr(
  ctx: Parameters<Parameters<typeof defineDoor>[0]["run"]>[0],
  repo: string,
  branch: string,
  root: string,
) {
  const text = ctx.svc.p.tasks[root]?.text ?? root;
  const title =
    (text.split(" — ")[0] ?? text).split("\n")[0]!.trim().slice(0, 200) || root;
  const extra: Record<string, unknown> = { branch, kind: "github" };
  const push = await run("git", ["push", "-u", "origin", branch], repo);
  let log = `git push -u origin ${branch}: exit ${push.code}\n${push.out}`;
  if (push.code !== 0) return { exitCode: push.code, log, extra };

  const head = await run(
    "git",
    ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
    repo,
    15_000,
  );
  const base =
    head.code === 0 ? head.out.trim().replace(/^origin\//, "") : "main";
  const body = `${text.slice(0, 2000)}\n\nGraveyard BBS thread: ${root}`;
  const pr = await run(
    "gh",
    [
      "pr",
      "create",
      "--head",
      branch,
      "--base",
      base,
      "--title",
      title,
      "--body",
      body,
    ],
    repo,
  );
  log += `\ngh pr create: exit ${pr.code}\n${pr.out}`;
  let out = pr.out;
  let code = pr.code;
  if (code !== 0) {
    // Already open from an earlier run: show that one.
    const view = await run(
      "gh",
      ["pr", "view", branch, "--json", "url", "-q", ".url"],
      repo,
      30_000,
    );
    if (view.code === 0) {
      out = view.out;
      code = 0;
      log += `\ngh pr view: ${view.out}`;
    }
  }
  const url = /https:\/\/\S+/.exec(out)?.[0];
  if (url) extra["pr_url"] = url;
  return { exitCode: code, log, extra };
}
