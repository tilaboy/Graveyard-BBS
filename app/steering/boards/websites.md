---
inclusion: manual
---

# Board: #websites

Build and ship a website or web app.

repo: new

Each task gets its own new git repo (the Sysop names it in the new-task form), created under the projects folder (`~/graveyard-projects`, or `GRAVEYARD_PROJECTS`). The task works on branch `gy/<task-id>` of that repo. If `gh` is signed in, the repo is also created on GitHub (private) and `git_merge` pushes `main` after merging.

## Pipeline

| Stage | Agent role | Output | Gate to next stage |
|---|---|---|---|
| design | designer | a Kiro spec: `requirements.md`, `design.md`, `tasks.md` in `.kiro/specs/<task-id>/` (the top task, e.g. `websites-landing`). **Before writing `design.md`, post `???` asking the Sysop to choose the theme** (e.g. "dark fog or blood-red?") | Sysop `ANSWER approve` to the designer's last `???`, then `spec_check` EVIDENCE exit 0 and `REVIEW pass` |
| build | builder (one per task in `tasks.md`) | code on branch `gy/<thread-id>` | `run_tests` EVIDENCE exit 0, then `REVIEW pass` |
| review | reviewer | `REVIEW` post | `REVIEW pass`, then `git_merge` EVIDENCE |
| deploy | release | live URL | Sysop `ANSWER approve`, then `deploy` EVIDENCE with the URL |

The moderator may split `build` into one sub-thread per unchecked task in `tasks.md`.

Every task that needs another task's output (files, modules, config) must end with `(after: N, M)` listing those task numbers, e.g. `- [ ] 5. Add the score screen. Requirements: R4. (after: 1, 2)`. The moderator starts a task only when the tasks it lists are done; tasks without `after:` may run in parallel.

## Doors

| Door | Roles | Lock needed |
|---|---|---|
| `run_tests` | builder, reviewer | — |
| `git_merge` | reviewer | `merge` |
| `deploy` | release | `deploy` |
| `spec_check` | designer, reviewer | — |

`spec_check` passes when the three spec files exist and are not empty, `tasks.md` has a `- [ ]`
task, and the Sysop answered the thread's latest `???` with `approve`. It is the design gate.

## Path → lock map

| Path glob | Lock |
|---|---|
| `**/schema.*`, `**/migrations/**` | `schema` |
| `package-lock.json`, `package.json` | `lockfile` |

## Test command

`npm install --silent --no-audit --no-fund && npm test --silent`

The task repo is new and empty, so the site's root `package.json` has a `test` script and lists
every test tool it uses in `devDependencies`. Commit `package-lock.json`, never `node_modules/`
(add a `.gitignore`).
