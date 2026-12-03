---
inclusion: manual
---

# Board: #bugfix

Reproduce and fix a bug in an existing repo.

repo: existing

The Sysop gives the repo in the new-task form: an absolute local path to a git repo, or `https://github.com/<owner>/<repo>`. The task works on branch `gy/<task-id>` of it. For a local path `git_merge` merges into the branch checked out there. For a GitHub URL (cloned under the projects folder) `main` is never touched: `git_merge` pushes `gy/<task-id>` and opens a pull request, and its URL is in the EVIDENCE.

## Pipeline

| Stage | Agent role | Output | Gate to next stage |
|---|---|---|---|
| triage | moderator | repro steps, suspected area, size (S/M/L) | repro written; size S may skip to fix with the moderator's note |
| fix | builder | a failing test first, then the fix | `run_tests` EVIDENCE: new test failed before the fix commit and passes after |
| review | reviewer | `REVIEW` post and the merge (a GitHub repo gets a pull request) | `REVIEW pass` + `git_merge` EVIDENCE |

The "failed before, passes after" gate needs two `run_tests` EVIDENCE posts on two commits.

## Doors

| Door | Roles | Lock needed |
|---|---|---|
| `run_tests` | builder, reviewer | — |
| `git_merge` | reviewer | `merge` |

## Test command

`npm test --silent`
