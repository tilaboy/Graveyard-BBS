---
inclusion: manual
---

# Board: #slides

Make a short slide deck from a brief.

repo: none

Work happens in the BBS checkout, on branch `gy/<task-id>`. The outputs (the deck HTML and `slides.md`) are downloadable from the thread: `O` open file, then `D` download.

## Pipeline

| Stage | Agent role | Output | Gate to next stage |
|---|---|---|---|
| outline | designer | Kiro spec: `requirements.md`, `design.md`, `tasks.md` in `.kiro/specs/<task-id>/` (`design.md` holds the slide-by-slide outline) | Sysop `ANSWER approve`, then `spec_check` EVIDENCE exit 0 and `REVIEW pass` |
| draft | builder | `decks/<slug>/slides.md` rendered to HTML | `run_tests` EVIDENCE: deck builds, slide count matches outline |
| review | reviewer | `REVIEW` post (facts, spelling, one idea per slide); no merge: #slides delivers files only | `REVIEW pass` |
| publish | release | deck viewable from `#slides` | `publish` EVIDENCE |

## Doors

| Door | Roles | Lock needed |
|---|---|---|
| `run_tests` | builder, reviewer | — |
| `publish` | release | — |
| `spec_check` | designer, reviewer | — |

## Test command

`npm test --silent -w decks/<slug>`

Every draft sub-task runs the deck's own tests, so a scaffold task can pass before the build
exists. The task that writes the build adds a test that runs it and checks the slide count
matches the outline.
