---
inclusion: manual
---

# Board: #arcade

Build a small browser game that runs as a BBS **door game**.

repo: new

Each task gets its own new git repo (the Sysop names it in the new-task form), created under the projects folder (`~/graveyard-projects`, or `GRAVEYARD_PROJECTS`). The task works on branch `gy/<task-id>` of that repo, so the game folder `games/<slug>/` lives there. If `gh` is signed in, the repo is also created on GitHub (private) and `git_merge` pushes `main` after merging.

## Pipeline

Tasks carry a mode: `spec` (default) or `vibe`.

| Stage | Mode | Agent role | Output | Gate to next stage |
|---|---|---|---|---|
| design | spec only | designer | Kiro spec: `requirements.md`, `design.md`, `tasks.md` in `.kiro/specs/<task-id>/` (the top task, e.g. `arcade-flip-ghost`) | Sysop `ANSWER approve`, then `spec_check` EVIDENCE exit 0 and `REVIEW pass` |
| build | both | builder | game in `games/<slug>/` (static HTML + JS) | `run_tests` EVIDENCE exit 0 |
| review | both | reviewer | `REVIEW` post | `REVIEW pass` + `git_merge` EVIDENCE |
| publish | both | release | game listed in the `[D]oors` menu | `publish` EVIDENCE |

`vibe` mode skips `design`. It never skips `review`.

## Doors

| Door | Roles | Lock needed |
|---|---|---|
| `run_tests` | builder, reviewer | — |
| `git_merge` | reviewer | `merge` |
| `publish` | release | — |
| `spec_check` | designer, reviewer | — |

`spec_check` passes when `requirements.md`, `design.md` and `tasks.md` exist and are not empty,
`tasks.md` has a `- [ ]` task, and the Sysop answered the thread's latest `???` with `approve`.
It is the design stage's gate (no merge for a spec).

In `tasks.md`, every task that needs another task's output (files, modules, config) must end with `(after: N, M)` listing those task numbers, e.g. `- [ ] 5. Add the score screen. Requirements: R4. (after: 1, 2)`. The moderator starts a task only when the tasks it lists are done; tasks without `after:` may run in parallel.

## Test command

`npm --prefix games/<slug> install --silent --no-audit --no-fund && npm --prefix games/<slug> test --silent` (a smoke test: page loads, game loop starts, score changes).

The task repo is new and empty, so `games/<slug>/` stands alone: its `package.json` has a `test`
script and lists every test tool it uses (for example `vitest`) in `devDependencies`. Do not rely
on packages from any other repo. Commit `package-lock.json`, never `node_modules/` (add a `.gitignore`).
