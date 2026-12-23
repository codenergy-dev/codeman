---
status: in progress
created_at: 2026-12-23T15:40:00-03:00
updated_at: 2026-12-23T15:40:00-03:00
commit: 49d3794
---

# Cover the default template end to end

## Goal

The [end-to-end suite](../development/e2e/suite.md) runs a task through the pipeline that `templates/codeman-task.yml` installs by default. It also covers a media member without its tool, and `assets` in a team with a generator's tool.

## Context

- The [plan for media stages in teams](2026-12-23-media-stages-in-teams-and-an-assets-stage.md) made the template run, by default: plan → route → merge-check → resolve-conflicts → a dynamic team → docs → review → preview.
- The existing scenarios' agents are scripted for one node per built-in stage, so they install the previous pipeline, frozen in `src/testing/classic-codeman-task.yml` (`installedTemplates` in `e2e/runtime/templates.ts`). No scenario runs the new default. Unit tests check only the template's shape and expressions.
- Single nodes remain a valid pipeline. The classic scenarios keep that coverage.
- The maintainer approved, on 2026-12-23:
  - adding scenarios instead of migrating the existing ones;
  - running the new scenarios locally, and only those.

## Decisions

Answered by the maintainer on 2026-12-23: add scenarios that install the real template, and keep the classic pipeline for the others.

## Steps

1. **Plan.** This file.
2. **The template in a scenario.** A scenario can start its repository with the real `templates/codeman-task.yml`, pinned as the others are, without pushing a pipeline of its own. Done when the runtime's unit tests cover it.
3. **`happy-path/default-template-to-done`.** It runs:
   - a plan without decisions;
   - a route that chooses `design` and `code`;
   - the dynamic team, which runs both with the merge agent;
   - the merge check without conflicts, so `resolve-conflicts` idles;
   - docs;
   - a review that passes;
   - the preview, which marks the pull request ready, and the task done.

   Done when it passes locally.
4. **`team/media-member-without-tool`.** The route chooses `image` and `code`. No generator profile serves `image`. Both agents run, and the image member's section of the run comment, and the job's log, show the warning. Done when it passes locally.
5. **`generators/assets-in-a-team`.** The route chooses `assets` and `code`. A group's pod serves the agent and an image generator. The `assets` member generates an image through its tool, the pod prepares the image family only once the run opens, and the run comment renders the file. Done when it passes locally.
6. **Docs.** Update `docs/development/e2e/suite.md` and `docs/development/e2e/scenarios.md` where they say no scenario runs the default template, and give the new scenarios and how a scenario installs the real template. Done when they match.
7. **Build.** `npm run lint`, `npm run typecheck` and `npm test` pass, and the three scenarios pass locally.
8. **Complete.** Set `completed`.

## Out of scope

- Migrating the existing scenarios to the new template.
- A scenario of a failed route in a dynamic team: its behavior is a follow-up of the plan for media stages in teams.
- Running the rest of the suite. The maintainer decides whether it runs, and where.
