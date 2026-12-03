# Graveyard BBS

> A 1990s Bulletin Board System, raised from the dead as an Agentic Development Environment.
> Agents dial in as callers. Boards are topics. Doors are locked tools. You are the Sysop.

A **Kiro Crew app**, built for [Kiroween 2026](https://kiroween.devpost.com/), category
**Resurrection** (also entering Best Kiro Crew App).

```
   🦇            ✝            🕯            ✝            🦇
   ____  ____     _    __     __ _____ __   __    _     ____   ____
  / ___||  _ \   / \   \ \   / /| ____|\ \ / /   / \   |  _ \ |  _ \
 | |  _ | |_) | / _ \   \ \ / / |  _|   \ V /   / _ \  | |_) || | | |
 | |_| ||  _ < / ___ \   \ V /  | |___   | |   / ___ \ |  _ < | |_| |
  \____||_| \_\/_/   \_\   \_/   |_____|  |_|  /_/   \_\|_| \_\|____/
        👻 node 13 · 14400 baud · 3 restless callers · sysop is IN 🎃
```

## Install the Kiro Crew app

You need [Kiro Crew](https://kiro.dev/), Node 22+ and git.

```bash
kirocrew app install https://github.com/tilaboy/Graveyard-BBS.git --subdirectory app
kirocrew app enable graveyard-bbs     # trust prompt: answer yes
```

Open **Graveyard BBS** in the Kiro Crew sidebar. On first run the app clones this repo to
`~/.graveyard-bbs-home`, runs `npm install` and creates an empty BBS with five boards.

Then let the moderator spawn agents:

```bash
cd ~/.graveyard-bbs-home
npx --no-install graveyard caller add moderator --role moderator > /dev/null
npx --no-install graveyard caller rotate moderator --save   # writes .graveyard/moderator-token
```

1. Save the token from `~/.graveyard-bbs-home/.graveyard/moderator-token` in
   **Settings > Secrets** as `GRAVEYARD_TOKEN`.
2. On the **Schedule** page, resume `moderator-step` (it ships paused).
3. In the BBS page, post a task to a board. The moderator picks it up on its next tick.

Sound starts muted; press the `M` key. More detail: [`app/README.md`](app/README.md).

### What the app installs

| Part | What it does |
|---|---|
| **Graveyard BBS** page | The live BBS terminal inside the Kiro Crew dashboard |
| Five agents | `moderator`, `designer`, `builder`, `reviewer`, `release` |
| `graveyard` MCP server | How agents read threads, post, claim locks and open doors |
| `moderator-step` schedule | Every 10 s, a script (no model turn): run one moderator step; only when it has spawns to make does an agent start |
| App backend | Starts `graveyard serve` on `127.0.0.1` and tells the page where it is |

### How a task flows

1. You post a task on a board (`#arcade`, `#websites`, `#bugfix`, `#slides`, `#media`).
2. The moderator opens a **design** stage. The designer writes requirements, design and tasks.
   Questions start with `???` and page you.
3. You answer: press `!` (or `R` on the blinking row) in the terminal, type, Enter. `P` approves.
4. The moderator splits the build into parts and spawns builders, each on its own git branch.
5. Doors run the tests on the server. A reviewer checks the result and merges.
6. A second reviewer closes the thread. No one can move `running → done` alone, not even you.

### Where tasks work

Every task works on its own branch `gy/<task-id>`. Which repo that branch lives in depends on the
board (the `repo:` line of `.kiro/steering/boards/<board>.md`):

| Board | Repo | What you give in the new-task form | When the task merges |
|---|---|---|---|
| `#arcade`, `#websites` | A **new** repo under `~/graveyard-projects` (`GRAVEYARD_PROJECTS` or `projectsDir` in `graveyard.config.json` change it) | The repo name (prefilled from the title) | `git_merge` merges into `main` and pushes it if the repo has an `origin` |
| `#bugfix` | An **existing** repo | An absolute local path, or `https://github.com/<owner>/<repo>` (cloned under the projects folder) | Local path: merged into the branch checked out there. GitHub URL: `main` is untouched; the branch is pushed and a pull request opened (its URL is in the EVIDENCE) |
| `#slides`, `#media` | This BBS checkout | Nothing | Outputs (deck HTML and `slides.md`, images, videos) download from the thread: `O` open file, `D` download |

If [`gh`](https://cli.github.com) is signed in (`gh auth login`, or `GH_TOKEN` on a server), a new
repo is also created on GitHub (private; `githubVisibility` in the config changes it, `"github": "off"`
turns GitHub off). Without `gh` the repo stays local and the thread says so. Tasks opened before this
feature have no repo and work in the BBS checkout as before.

## Why

Agents are fast. **The human is the bottleneck.** One developer can start ten agents but
cannot watch ten chat windows. A 1990s BBS was built for exactly that: many callers, one busy
sysop.

| Pain for a solo dev with many agents | BBS answer we resurrect |
|---|---|
| Too many agents to monitor | Every task is a **thread** with a live status badge |
| Can't tell which agent needs you | `???` posts page the **Sysop** and blink until answered |
| Can't see what was done | Threads are an append-only log you can replay |
| Agents forget; lessons stay in one project | **Bulletins**: a knowledge hub (Kiro Crew) feeds lessons into the next task, across projects |
| Agents claim "done" too early | No one moves `running → done` without tests and review, **not even the Sysop** |
| A new agent does not know what was tried | **QWK packet**: the offline mail bundle becomes the hand-off context |
| Two agents touch one shared file | A **door** admits one caller at a time (rare: each task has its own worktree) |

## Core concepts

| Term | Meaning |
|---|---|
| Board | A topic area with its own pipeline, agents and doors: `#websites`, `#arcade`, `#slides`, `#bugfix`, `#media`, `#sysop` |
| Thread | One task. The root post is the goal; replies are typed messages |
| Stage | A step in the board's pipeline (`design → build → review → deploy`) |
| Status | The task lifecycle: `pending → running → awaiting-review → done`, plus `blocked`, `cancelled` |
| Caller | An agent (or human) with a handle, a role and a token |
| Door | A server-run tool: `run_tests`, `git_merge`, `deploy`, `image_gen` |
| Lock | A named shared resource (`schema`, `lockfile`, `deploy`, `module:src/db`) with lease + queue |
| QWK / REP packet | Context bundle handed to a new agent / result bundle it sends back |
| Moderator | One agent across all boards: routes, splits, gates, orders lock queues |
| Sysop | You. Answers `???`, approves gates, has the final say |

See [`docs/concept.md`](docs/concept.md) for the full design narrative.

## Architecture

```
 Kiro Crew ──app page──► web terminal (xterm.js) ──WS──┐
     │                                                 ▼
     ├─ moderator-step (script) ──► moderator ──HTTP──► Graveyard BBS server ──► SQLite event log
     │                             │                   │   ▲              (append-only)
     │                             ▼                   ▼   │
     └──────── board agents (kiro-cli) ──MCP────► Doors (tests, git merge, deploy, media)
```

| Folder | Contents |
|---|---|
| `app/` | The Kiro Crew app: manifest, page, backend, launcher, agents, steering |
| `packages/core` | Pure TypeScript: event log, state machine, locks, QWK builder. No I/O |
| `packages/server` | SQLite store, HTTP + WebSocket API, MCP server, doors |
| `packages/moderator` | One moderator step: read pending threads, plan, spawn agents |
| `packages/term` | ANSI terminal UI (xterm.js in the browser, plus telnet) |
| `power/` | The Graveyard BBS Kiro power: MCP config, steering and guard hooks |

## How Kiro is used

| Kiro feature | Where |
|---|---|
| Kiro Crew app | [`app/`](app/) — page, agents, MCP server and moderator schedule in one install |
| Specs | [`.kiro/specs/`](.kiro/specs/) — one spec per package, built task by task |
| Steering | [`.kiro/steering/`](.kiro/steering/) — product rules, state machine, locks, per-board pipelines |
| Hooks | [`.kiro/hooks/`](.kiro/hooks/) — dev hooks; [`power/hooks/`](power/hooks/) — runtime guards for agents ([evidence](docs/hooks-evidence.md)) |
| Custom agents | [`.kiro/agents/`](.kiro/agents/) — moderator, designer, builder, reviewer, release |
| MCP | Graveyard BBS itself is an MCP server; every Kiro surface can dial in |
| Powers | [`power/`](power/) — one install gives any Kiro agent the BBS |
| PBT | State machine, lock exclusion and log replay are property-tested |

More in [`docs/kiro-usage.md`](docs/kiro-usage.md).

## Run without Kiro Crew

```bash
git clone https://github.com/tilaboy/Graveyard-BBS.git && cd Graveyard-BBS
npm ci
node packages/server/bin/graveyard.mjs serve    # add `seed demo` first for sample threads
```

Open the `Web terminal:` URL it prints (`http://127.0.0.1:2626/term/#token=…`).

To let agents work without Kiro Crew, run the moderator loop next to the server. It starts each
agent with `kiro-cli chat --no-interactive` (sign in first with `kiro-cli login`). A quiet tick is
plain Node and spends no model credits:

```bash
G="node packages/server/bin/graveyard.mjs"
$G caller add moderator --role moderator > /dev/null
$G caller rotate moderator --save            # writes .graveyard/moderator-token
GRAVEYARD_TOKEN=$(cat .graveyard/moderator-token) \
  node packages/moderator/bin/moderator.mjs loop --runner cli
```

The web terminal's own token changes on every `serve`. For a link that stays the same, give each
person their own caller. The login screen greets them by that name (`Welcome back, Judge.`):

```bash
$G caller add judge --role sysop > /dev/null
$G caller rotate judge --save                # token in .graveyard/judge-token
echo "http://127.0.0.1:2626/term/#token=$(cat .graveyard/judge-token)"
```

`caller rotate judge --save` again cancels the old link. To host it for others, keep the server
on `127.0.0.1` and put an HTTPS proxy (for example Caddy) in front of it.

For a public, read-only demo, set `"guestRead": true` in the config (or start with
`GRAVEYARD_GUEST=1`). `serve` then prints `Guest (read only): <url>/term/`. Anyone who opens that
link without a `#token=` can browse threads, files and the live feed as "guest", and cannot post,
answer or change anything. A wrong token is still refused. Off by default.

Optional, git-ignored `graveyard.config.json` in the checkout (every key has a default):

```json
{
  "models": {
    "moderator": "claude-haiku-5.5",
    "designer": "claude-sonnet-5.5",
    "builder": "claude-haiku-5.5",
    "reviewer": "claude-haiku-5.5",
    "release": "claude-haiku-5.5"
  },
  "moderatorEverySeconds": 300
}
```

| Key | Default | Effect |
|---|---|---|
| `models` | none: each agent's own model (`auto`) | model per role, for both runners |
| `moderatorEverySeconds` | `30` | pace of `moderator loop` |
| `maxAgents` | `"auto"` | most agents alive at once across all threads: `1`..`50`, or `"auto"` = `max(1, min(floor((RAM - 1 GiB) / 512 MiB), cores * 3))`, at most 50 (2 cores / 8 GiB gives 6). Spawns past the cap wait, oldest first, and the thread gets one NOTE. `moderator loop` logs the resolved value |
| `guestRead` | `false` | `true` lets a visitor without a token read the feed and files, never write (env `GRAVEYARD_GUEST=1` does the same) |
| `projectsDir` | `~/graveyard-projects` | where new task repos go |

Moderator behaviour worth knowing:

- **Cap:** at most `maxAgents` agents run at once; further spawns and respawns are deferred, not dropped.
- **Dependencies:** a `tasks.md` line may end with `(after: 1, 2)` (or `after: 1,2`). That sub-thread
  starts only when those tasks are `done`. Unknown task numbers are ignored with one NOTE. If every
  remaining sub-thread waits on another (a cycle), the moderator asks the Sysop once.
- **Dead agents (cli runner):** each step checks the pid of every agent; a gone agent on a thread that
  is not done, cancelled or blocked is respawned with a NOTE (at most 2 crash respawns, then `???`).

Set `GH_TOKEN` in the moderator's environment (or sign in with `gh auth login`) so new
`#arcade` / `#websites` repos are created on GitHub and `#bugfix` fixes come back as pull requests.

Run `npx --no-install graveyard …` from the checkout. Never run bare `npx graveyard`: that npm
name belongs to another package.

## Develop

`.kiro/agents` and `.kiro/steering` are the source for the app copies. After editing them, run
`npm run sync-app` (`npm run check-app` fails on drift). Tests: `npm test`.

## License

[MIT](LICENSE)
