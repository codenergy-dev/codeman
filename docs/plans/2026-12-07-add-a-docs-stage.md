---
status: completed
created_at: 2026-12-07T12:51:00-03:00
updated_at: 2026-12-07T14:13:00-03:00
commit: 2dfae40
---

# Add a docs stage

## Goal

Codeman publishes a `docs` stage that a pipeline places before review. It checks that the documentation stays true, coherent and concise after the task's change, and fixes it: no ambiguity, contradiction, false statement or needless text (text that repeats itself, restates what the reader already has, or is denser than the subject needs).

## Context

- The code stage already updates the documentation when behavior changes ([`stages/code.md`](../../stages/code.md), step 3), and review checks "that the documentation matches it" ([`stages/review.md`](../../stages/review.md), step 2). Both do it in passing, next to their main work. No stage owns the documentation's quality.
- Codeman already publishes stages that no default pipeline places: `resolve-conflicts`, `merge` and `preview` (`PACKAGED_STAGES` in `src/stages.ts`). Such a stage is not routed, its label is `codeman:<name>`, and a repository's file of it keeps its contract and may only narrow it ([stage instructions](../tasks/stage-instructions.md#what-every-stage-keeps)). `docs` fits there: it is shown commented out in `templates/codeman-task.yml`, between test and review, as `preview` is after review.
- An unrouted node before review works on every leg that reaches it ([the pipeline](../tasks/pipeline.md)). Packaged stages cannot be team members (`src/pipeline.ts`), which suits `docs`: it checks work that is already done.
- A stage's `changes` is a list of `.gitignore` patterns, `!` included, and the change policy already keeps `.codeman/` out of reach and `docs/web/` for the web stage alone ([change policy](../runs/changes.md#change-policy)). The task's own plan is always allowed.
- Every agent receives the repository's documentation rules (in Codeman's own case, `AGENTS.md`'s "Documentation" section). The stage's instructions must hold for any repository: they defer to those rules where they exist.
- Review reads the previous stage's notes, so what the docs stage cannot fix reaches it.

## Decisions

The maintainer accepted every recommendation on 2026-12-07: 1A, 2A, 3A, 4A and 5A.

1. **What the stage may change.**
   - A. Documentation only, enforced by its contract: `docs/**`, `**/*.md`, `**/*.mdx`, `**/*.rst` and `**/*.adoc`, except `docs/plans/**` (the project's history; the task's own plan stays allowed) and `docs/preview/**` (the preview's). Comments and docstrings in code are reported, not changed. A repository may narrow the list, never widen it.
   - B. `changes: all`, with instructions to change documentation only. A repository narrows it with `changes`.
   - **Recommendation: A.** The stage runs after test: a code change of its own would reach review untested. A repository whose documentation has another format (an HTML site, for example) uses a stage of its own instead.
2. **How far it looks.**
   - A. The task's reach: the documentation the task changed, the documentation that describes what the task changed (found by searching for the names, settings, commands and paths in the diff), and the indexes and links that lead to them. Problems found outside that reach are listed in the summary, not fixed.
   - B. All of the repository's documentation, on every run.
   - **Recommendation: A.** B costs a full read on every leg, and fills the task's pull request with changes unrelated to it.
3. **When the code and the documentation disagree.**
   - A. The stage fixes the documentation when it is the documentation that is wrong. When the code departs from the plan or its decisions, it does not bend the documentation to match: it reports the disagreement in its summary, and review, which reads it, sends the work back or asks the maintainers. Statuses: `done`, `skipped`, `partial` and `blocked`.
   - B. As A, and the stage may also report `decisions` to ask the maintainers which is true.
   - **Recommendation: A.** Review already has the last word and asks the maintainers when needed; one place to ask keeps the task's decisions in one comment.
4. **Where the node may go.**
   - A. `select` refuses a `docs` node that does not come before review, as it refuses a `preview` node that does not come after it.
   - B. No check: a stage of no default pipeline may also come after review.
   - **Recommendation: A.** After review, its changes would reach the pull request without review seeing them.
5. **Whether the route chooses it.**
   - A. Not routed, like every packaged stage: it works on every leg that reaches it, and reports `skipped` quickly when the task touches no documented behavior. A repository may give its node a `when`.
   - B. Routed: the route decides, from the stage's `description`. This needs packaged stages that are routed, which Codeman does not support today.
   - **Recommendation: A.** A check that the route may skip would be skipped when it matters most: when nobody noticed the documentation drifted.

## Steps

1. **Plan.** This file. Done: reviewed, and its decisions answered on 2026-12-07.
2. **The packaged stage.** `docs` in `PACKAGED_STAGES`, with a `DOCS_STAGE` constant (`src/stages.ts`). `stages/docs.md` sets `label: codeman:docs`, `routed: false`, the `changes` of decision 1 and the statuses of decision 3. Its body tells the agent to:
   1. read the plan, its decisions, the notes of the previous stage and `git diff origin/{{default-branch}}...HEAD`, and find the documentation in its reach (decision 2);
   2. follow the repository's documentation rules where it has them, and the criteria below where it does not;
   3. check each statement in reach against the code at `HEAD`: **true** (defaults, names, paths, commands and examples match the code), **coherent** (no page contradicts another, the plan's decisions, or the glossary's terms), **unambiguous** (one reading, concrete values), **in one place** (a fact lives in one file and is linked elsewhere), **concise** (no repetition, no restating what the code or a linked page says, no padding, no density the subject does not need, without cutting what a reader needs to act), and **stable** (links and anchors resolve, indexes list the pages);
   4. fix what is wrong in reach; leave other plans and changelog entries as they are, since they are history;
   5. report what the code gets wrong (decision 3) and what is wrong outside the reach, without changing it;
   6. report `skipped` when the task changes no documented behavior and touches no documentation.

   Done when `src/instructions.test.ts` loads it and the wiring checks pass.
3. **Its place in the pipeline.** `select` refuses a `docs` node that does not come before review (`src/pipeline.ts`). Done when a unit test covers a node after review and one before it.
4. **Template.** A commented `docs` node between test and review in `templates/codeman-task.yml`, which says to make review need it. Done when `src/templates.test.ts` passes.
5. **Tests.** A flow test of a docs node before review whose change to a code file is dropped and whose change to a page is committed. An e2e scenario `pipeline/docs-before-review`. Done when the unit and flow tests pass; whether and where the e2e scenario runs is the maintainer's decision.
6. **Docs.** A new `docs/tasks/docs-stage.md` (what it checks, what it may change, where it goes, how to narrow it), listed in `docs/README.md`. Also updated: `docs/tasks/stages.md`, `docs/tasks/stage-instructions.md` (the files table), `docs/tasks/pipeline.md` (what `select` enforces), `docs/tasks/lifecycle.md` (the label), `docs/tasks/teams.md` (members), `docs/runs/changes.md` (the stage's own paths), `docs/glossary.md` (stage) and an entry in `docs/installation/upgrading.md`. Done when they match the code.
7. **Build.** `dist/` rebuilt; `npm run lint`, `npm run typecheck` and `npm test` pass.
8. **Complete.** Set `completed`. Done on 2026-12-07.

## Out of scope

- Adding `docs` to the default pipeline, or making it routed.
- Changing comments and docstrings in code.
- Rewriting the code or test stages' instructions about documentation.
- A full audit of a repository's documentation outside the task's reach.

## Progress

- Steps 2 to 7 are done, committed as `80e0972`, which the upgrading entry names, on the branch `features/add-a-docs-stage`. `npm run lint`, `npm run typecheck`, `npm test` (1468 passed) and `npm run build` pass.
- Step 5, locally on 2026-12-07, with Docker and no profile: `pipeline/docs-before-review` passes in the simulator. The suite on GitHub Actions has not run.
- Two details the steps did not foresee:
  - A `.gitignore` pattern cannot take back a file whose folder an earlier pattern matched: `docs/**` matches the folder `docs/plans`, so `!docs/plans/**` alone keeps its files in. The contract also excludes each folder itself, `!docs/plans/` and `!docs/preview/`, and a unit test covers it.
  - A unit test used `docs` as a team member of the repository's own, which is now refused: it is called `guide`. The team tests' pipeline drops the template's commented docs node, as it drops its commented team.
- The plan is complete before the suite runs on GitHub Actions, which is the maintainer's to start. If it fails, the plan is reopened.
