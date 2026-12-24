---
status: completed
created_at: 2026-12-23T18:10:00-03:00
updated_at: 2026-12-23T20:15:00-03:00
commit: 0089176
---

# A failed route blocks the task

## Goal

When Codeman cannot use the routing agent's result, the task goes to `codeman:blocked`. The run comment says why, and how to try again. No routed node runs on a route that did not work.

## Context

Today a route that cannot be used falls back to a fixed order: the routed nodes after the route, in the pipeline's order, from design for a task just planned, from code for a request or a review (`applyRoute` in `src/steps/apply.ts`, [when its result cannot be used](../tasks/stages.md#when-its-result-cannot-be-used)).

This covers three cases:

- the routing agent failed or ran out of time;
- it wrote no `output.json`;
- it wrote an invalid one.

With the template's dynamic team, the fixed order runs every possible member: nine members and the merge agent, where four ran before (the follow-up of the [plan for media stages in teams](2026-12-23-media-stages-in-teams-and-an-assets-stage.md#follow-ups)). An e2e run of the [plan for the default template](2026-12-23-cover-the-default-template-end-to-end.md) showed the cost. The team ran all of them in one job, and the job's 3 GB of memory killed an agent.

The maintainer decided on 2026-12-23: block the task, with the reason of the failure and what to do to try again.

What already exists:

- `/codeman continue` on a task blocked at the route runs the routing agent again. The trigger is `continue`, and the maintainer's guidance is under Requests ([the resume point](../tasks/pipeline.md#the-resume-point)).
- A route that Codeman could not give access to its model already blocks the task, with `/codeman continue` to go on.
- A record without a route, from before routing, still goes on in the fixed order. That is a different path, which this plan keeps.

## Decisions

1. **Where it applies.** The maintainer's decision reads as every failed route.
   - **Option A: every pipeline.** The fixed order disappears: single routed nodes block as dynamic teams do.
   - **Option B: dynamic teams alone.** A pipeline of single routed nodes keeps the fixed order.

   Recommendation: A. One behavior is simpler to explain. The fixed order also runs stages that nobody chose: in a task just planned it runs design, the media stages and test, each costing an agent run.
2. **An e2e scenario.**
   - **Option A: add one and run it locally.** `failures/route-fails-blocks` installs the template. The routing agent writes an invalid output, and the task blocks without any member running. Then `/codeman continue` routes again, and the task goes on to done.
   - **Option B: unit tests alone.**

   Recommendation: A. No scenario covers this path today, and its earlier behavior is what exhausted the job's memory.

Answered by the maintainer on 2026-12-23: 1. A, every pipeline. 2. A, add the scenario and run it locally, alone.

## Steps

1. **Plan.** This file.
2. **Block.** In `applyRoute`, a route that cannot be used blocks the task in place of the fixed order:
   - the run's outcome is `failed`;
   - the error goes to the log and to the run comment;
   - the message gives what to do.

   The `route.fallback` field of the task context, which only the fixed order read, goes away. Done when the unit tests cover each case: an agent that failed, a missing `output.json`, and an invalid one.

   Done: `applyRoute` blocks, and `route.fallback` is gone. An agent that failed and a missing `output.json` share one path, which a test covers with no `output.json`. A route without review covers an invalid one.
3. **What to do, in the message.** The run comment names the reason, then says how to try again:
   - `/codeman continue <guidance>` routes again, the guidance reaching the router;
   - `/codeman replan <what to change>` applies when the plan itself must change;
   - when the agent did not finish, the run's log and the profile's time limit say why.

   Both languages carry it. Done when `en` and `pt-BR` have the message and a test reads it.

   Done: `routeBlocked` replaces `routeFallback`, and tests read it in both languages.
4. **The same run idles after the route.** When the route blocks, no routed node of the same workflow run starts, and a dynamic team runs no member and no merge agent. Done when a test covers the team.

   Done: the blocked state already stops the run: `continues` is false, so the claim ends and later nodes are idle. The route also records no stage chosen and writes no `stages` output, so a dynamic team's round is empty. A team test covers it.
5. **The requests survive.** A route started by `/codeman fix`, or by a review, that blocks keeps its requests unhandled, so the route after `/codeman continue` reads them again. Done when a test covers it, or the test shows it already holds.

   Done: it did not hold. A blocked finish marks the requests handled, so the route after `/codeman continue` saw only the guidance. Now the blocked route records the window of requests it saw, and the next route reads it again, as do the stages it chooses. Tests cover a `/codeman fix` and a review requesting changes.
6. **E2E.** Write `failures/route-fails-blocks` and run it locally, alone, with `--down`. Done when it passes.

   Done: it passed locally on 2026-12-23 (`[e2e] PASS failures/route-fails-blocks (386.5s)`, `1 passed, 0 failed.`), and `--down` stopped the services. The route's output leaves out review, and its fix pass keeps it so: the task blocks with the new message, and only the plan and the route have runs. After `/codeman continue`, the routing agent's task holds the guidance, and the task reaches done through the code member and the merge agent.
7. **Docs.** Update these pages:
   - [stages](../tasks/stages.md#when-its-result-cannot-be-used): replace the fixed order with the block.
   - [lifecycle](../tasks/lifecycle.md): the diagram gets `routing --> blocked`, and the blocked table gets a row for a failed route.
   - [teams](../tasks/teams.md), where it mentions a failed route.
   - The e2e scenarios page.
   - [upgrading](../installation/upgrading.md): an entry for the change in behavior, and the fixed-order row of the media stages entry.
   - The follow-up of the plan for media stages in teams: point to this plan.

   Done when no page describes the fixed order for a failed route.

   Done: stages, lifecycle (diagram and blocked table), teams, the glossary's fixed order, the e2e suite and scenarios pages, and an upgrading entry with the media entry's row. The media plan's follow-up points here, and the default-template plan's out-of-scope line gets a pointer.
8. **Build.** `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` pass, and `dist/` is current. Done when all pass.

   Done: lint and typecheck pass, `npm test` passes 1909 tests (11 skipped, 0 failed), and `dist/` is rebuilt; lint and the tests pass again after the build.
9. **Complete.** Set `completed`.

   Done.

## Taken while implementing

- **Where the requests wait.** A route that cannot be used records itself as `failed`, with no stage chosen and the window of requests it saw. The handled IDs still advance, so the requests start no run again. The next route reads the window, and keeps its start for the stages it chooses.
- **One message for an agent that did not finish.** An agent that failed and a missing `output.json` look alike in the job's results, so one message covers both. It points to the run log and to `agent-minutes`.
- **Other blocks before the route's logic.** A route blocked before its agent ran, as without a key, still marks the requests handled. That is not a route whose result cannot be used, so it is left as it is.
- **The glossary.** Its fixed order described the failed route's fallback; it now names records without a route, which still use it, and says a failed route blocks.

## Out of scope

- Records without a route, from before routing: they keep the fixed order.
- Retrying the routing agent on its own before blocking.
- Running the rest of the e2e suite. The maintainer decides whether it runs, and where.
