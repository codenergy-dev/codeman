---
status: completed
created_at: 2026-12-23T15:40:00-03:00
updated_at: 2026-12-23T19:40:00-03:00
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
2. **The template in a scenario.** A scenario can start its repository with the real `templates/codeman-task.yml`, pinned as the others are, without pushing a pipeline of its own. Done when the runtime's unit tests cover it. Done: a repository's `pipeline` field, `classic` by default or `template` (`installedTemplates` in `e2e/runtime/templates.ts`), covered by `templates.test.ts` and `scenario/load.test.ts`; `scenarios.test.ts` checks a `generators` scenario's installed pipeline, with each team's members and merge agent, when it pushes none.
3. **`happy-path/default-template-to-done`.** It runs:
   - a plan without decisions;
   - a route that chooses `design` and `code`;
   - the dynamic team, which runs both with the merge agent;
   - the merge check without conflicts, so `resolve-conflicts` idles;
   - docs;
   - a review that passes;
   - the preview, which marks the pull request ready, and the task done.

   Done when it passes locally. Done: it passes locally.
4. **`team/media-member-without-tool`.** The route chooses `image` and `code`. No generator profile serves `image`. Both agents run, and the image member's section of the run comment, and the job's log, show the warning. Done when it passes locally. Done: it passes locally, with the job's log read by a new `logs` check.
5. **`generators/assets-in-a-team`.** The route chooses `assets` and `code`. A group's pod serves the agent and an image generator. The `assets` member generates an image through its tool, the pod prepares the image family only once the run opens, and the run comment renders the file. Done when it passes locally. Done: it passes locally.
6. **Docs.** Update `docs/development/e2e/suite.md` and `docs/development/e2e/scenarios.md` where they say no scenario runs the default template, and give the new scenarios and how a scenario installs the real template. Done when they match. Done: `fakes.md` needed no change.
7. **Build.** `npm run lint`, `npm run typecheck` and `npm test` pass, and the three scenarios pass locally. Done: 1,904 Node tests pass, 11 skipped; the three scenarios passed together, with `--down`, in 418 s (`generators/assets-in-a-team`), 334 s (`happy-path/default-template-to-done`) and 326 s (`team/media-member-without-tool`).
8. **Complete.** Set `completed`. Done on 2026-12-23.

## Taken while implementing (2026-12-23)

Not asked; recorded for the review.

- **The field.** A repository's `pipeline: template`, not a scenario's: the pipeline is a file of a repository, and a world may hold several.
- **A `logs` check.** No check read a job's log, which step 4 asks for. `logs: [{ job, contains, count }]` reads the logs of every run's ended jobs, under the simulator and act.
- **Every scenario runs the template's pipeline.** The three scenarios install it, so the media member and `assets` are dynamic team members, and the whole pipeline runs each time.
- **The route lists every routed stage.** With the template, the routed stages are the dynamic team's nine possible members, so the route's `skipped` names the seven it does not choose. A first run that left them out failed the route: the team then ran all nine members and its merge agent in one job, and the e2e job's 3 GB of memory killed an agent (the follow-up of a failed route in the [plan for media stages in teams](2026-12-23-media-stages-in-teams-and-an-assets-stage.md#follow-ups)).
- **Per-run downloads, as the pod shows them.** The group of `generators/assets-in-a-team` also serves TripoSR, to `model-3d` alone, which no run of the task may use. The gateway's `/admin/status` gives the image family and model `prepared`, and TripoSR's family and model `not requested`; the mirror served the image model's files and none of TripoSR's. The suite cannot tell a run's request from the first job's own, which both prepare the family.

## Out of scope

- Migrating the existing scenarios to the new template.
- A scenario of a failed route in a dynamic team: its behavior is a follow-up of the plan for media stages in teams. Later covered by `failures/route-fails-blocks`, in the [plan for a failed route that blocks the task](2026-12-23-a-failed-route-blocks-the-task.md).
- Running the rest of the suite. The maintainer decides whether it runs, and where.
