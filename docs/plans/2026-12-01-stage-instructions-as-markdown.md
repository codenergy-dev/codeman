---
status: completed
created_at: 2026-12-01T12:10:00-03:00
updated_at: 2026-12-04T11:19:00-03:00
commit: 6d693d6
---

# Stage instructions as Markdown

## Goal

Each stage's instructions and contract are a Markdown file: Codeman's built-ins in `stages/<name>.md`, which a repository overrides, extends or adds to in `.codeman/stages/<name>.md` or with a node's `instructions:`. New names are new stages, with their own label, statuses, declared outputs and allowed changes, which the pipeline may place, route and serve with profiles.

## Context

- This is child plan 3 of the [umbrella plan to declare the task pipeline](2026-11-29-declare-the-task-pipeline.md), on a branch cut from the [plan to run several stages per run](2026-11-30-run-several-stages-per-run.md). Its decisions come from the umbrella plan: decision 4 (instructions as Markdown, overrides, `extends`, custom stages), and its [Instructions](2026-11-29-declare-the-task-pipeline.md#instructions) and [Routing](2026-11-29-declare-the-task-pipeline.md#routing) sections.
- Today the stages' texts are code: `STAGE_ROLES`, `STAGE_WORK` and the plan and route prompts in `src/prompt.ts`; their statuses in `STAGE_STATUSES` (`src/output.ts`); their labels in `src/state.ts` and `src/stages.ts`; their allowed changes in `stagePolicy` (`src/policy.ts`). The pipeline accepts only the seven built-in names (`src/pipeline.ts`).
- The jobs check Codeman out at `job.workflow_sha` in `.codeman/action`, so a file of Codeman's repository beside `dist/` is there at runtime, as `AGENTS.md` and the web tool's page are.

### What the maintainer decided (umbrella plan, 2026-11-29 and 2026-11-30)

- Built-ins are `stages/<name>.md` in Codeman's repository, each with a front matter contract.
- `.codeman/stages/<name>.md` on the default branch overrides the built-in of that name. A node's `instructions:` names another file: a path in the repository, or `owner/repo/<path>@<sha>`, read with `readPublicFile`, with a warning when the ref is not a full SHA.
- `extends: codeman/<name>` adds the file's body to the built-in's, and inherits its contract, which the file may only narrow.
- New names are new stages: nodes, profiles' `stages`, a label `codeman:<name>` or the front matter's `label`, created on demand, and routing when the front matter says so, with a one-line description.
- The frame stays injected: rules, untrusted input, the jail's paths and scratch directories, the clock and the notice, the output shape derived from the contract, the limits, the progress notes.
- Fixed: the plan's decisions and path, the route's choice, review's `changes`, `decisions` and last word, review's changes discarded. Custom stages choose among `done`, `skipped`, `partial`, `blocked`, `decisions`, `awaiting-workflow`; never `changes`.
- Declared outputs are typed (string with `max`, boolean, number, enum, list of strings or enums with `max-items`), validated strictly by `apply`, recorded in the node's record and given in its `result`.
- A node's `changes` narrows the change policy, never widens it. `.codemanignore`, the hard rules, the setup action's protection and today's special cases still apply; the special cases become the built-ins' defaults.
- The log and the panel say where each stage's instructions came from, with the path and the blob SHA.
- `select` validates the instructions with the pipeline, and refuses a node without instructions or an invalid front matter, naming the file and the line.

## Decisions

The maintainer's answers above leave these to this plan. Each has a default, recorded here for the review; none blocks the work.

1. **`decisions` and `awaiting-workflow` for custom stages** (asked by the umbrella plan). Both are allowed: the outcomes of both are generic in `apply` (decisions start the `decisions` leg again once answered; workflows wait, or are deferred until accepted). A node after review whose stage allows `awaiting-workflow` is refused: deferring its runs to after review means nothing there.
2. **Custom nodes after review.** The brief places a custom `preview` node after review, which the [pipeline's rules](../tasks/pipeline.md#what-codeman-enforces-and-what-it-teaches) refuse today. Default: no built-in stage comes after review, but custom ones may, unrouted. Review keeps its last word on the work: its `changes` and `decisions` stand, and a node after it cannot ask for changes. When review passes, its report goes on the pull request, and the nodes after it work; the last one to finish marks the pull request ready and the task `done`.
3. **The contract of a built-in name is the built-in's.** A repository's file of a built-in name, with or without `extends`, may only narrow it: `extends` decides only whether its body is added to the built-in's or replaces it. So no override can unwire the plan, the route, review or web.
4. **`extends` names the file's own stage.** `extends: codeman/code` is accepted in a file for the `code` node only. A custom stage that wants code's text copies it.
5. **What a file may narrow.** `changes` (paths the stage may change, `.gitignore` syntax, intersected with the built-in's and the node's), `statuses` (a subset that keeps `done`, `partial`, `blocked`, and review's own), and `description`. A file may add declared `outputs` to a working stage, built-in or custom: they are data, and widen nothing Codeman enforces. `label` and `routed` of a built-in are fixed.
6. **Labels.** A custom label is `codeman:<lowercase name>`, distinct from Codeman's states and from other stages' labels, so the panel and the filters recognize it. Codeman knows the custom labels from the pipeline. A task whose label belongs to no stage of the pipeline any more reads as `new`, as an unknown label does today: relabel it by hand.
7. **Profiles' `stages`.** Settings are read before, and apart from, the pipeline, and an organization's settings serve repositories with different pipelines. So `stages` accepts any valid stage name, and `select` warns when a profile names a stage the pipeline does not have.
8. **Placeholders.** A body may use a fixed set of `{{name}}` placeholders, such as `{{default-branch}}` and `{{plan-path}}`; others are left as they are. The built-ins need them for the values their texts held in code.
9. **The node's `changes`.** A pipeline's `with.changes` lists patterns separated by spaces or lines, or `none`. `stage.yml` declares it and `instructions`, which GitHub requires of a called workflow's inputs, and `select` reads them from the pipeline.
10. **Where the instructions travel.** `select` resolves every node's instructions when it reads the pipeline, and carries them in the task's context with the flow, so a later node's `start` reuses them. One commit of Codeman per run already holds; a run reads the repository's files once.

## Steps

1. **Plan.** This file. Done when committed.
2. **Stage files.** `stages/<name>.md` for the seven built-ins; `src/instructions.ts` reads front matter with `src/yaml.ts`, checks contracts, resolves `extends` and placeholders, and computes blob SHAs. The e2e runtime copies `stages/` into its checkout of Codeman. Done when unit tests cover parsing, contracts, narrowing and errors with lines.
3. **Prompts.** `src/prompt.ts` takes each stage's body from its instructions and keeps the frame. Done when `src/prompt.test.ts` passes and a snapshot of the built-ins' prompts, taken before the change, differs only in wording the contract forces, listed in Progress.
4. **Custom stages through the engine.** `Stage` becomes any valid name; the pipeline accepts custom nodes and `instructions` and `changes`; `select` resolves and logs instructions; labels; routing among routed nodes; output validation with declared outputs; the policy's narrowing; outcomes and the end of the work after review; the panel and the run comment; profiles' `stages`. Done when `npm test`, lint and typecheck pass.
5. **Flow tests.** A custom `preview` node after review, with only `docs/preview/**` and a declared `summary`; a routed custom stage; an `extends` override. Done when they pass.
6. **Workflows.** `stage.yml` declares `instructions` and `changes`. Done when `src/templates.test.ts` passes and `dist/` is rebuilt.
7. **e2e.** `pipeline/custom-preview-after-review` and `pipeline/extends-code`, with no Docker profile. Done when both pass locally.
8. **Docs.** `docs/tasks/stage-instructions.md`, and stages, pipeline, profiles, changes, lifecycle, glossary, the index and the upgrade guide. Done when they match the code.
9. **Complete.** Set `completed` once the e2e suite passed on GitHub Actions.

## Out of scope

- Checks (plan 4) and team mode (plan 5).
- Custom triggers or entries: custom stages use the existing triggers.
- Declared inputs of a stage, and templating beyond the fixed placeholders.
- Migrating tasks in flight (umbrella decision 6).

## Progress

- 2026-12-01: steps 1 to 8 are done (`c6c45b6` to the commit that rebuilds `dist/`). `npm test`, lint and typecheck pass, but for `src/gateway/bootstrap.test.ts`'s python3 download, which fails on this machine before these changes too.
- Step 3: a snapshot of 38 prompts of the built-ins (plan, route for each trigger, each working stage with and without requests, history and a deadline, their wrap-ups and notices), taken at `6d693d6`, differs only in the working stages' output shape, which now follows the contract: the JSON example lists `workflows` and `decisions` only for a stage that may report `awaiting-workflow` or `decisions`; the status meanings are those of the stage's own statuses; the decisions' sizes are given only to a stage that may ask them. The bodies, the plan's and route's prompts, the wrap-ups and the notices are identical. `src/prompt.test.ts` passes unchanged.
- Choices made while building, within the decisions above:
  - `select` resolves every node's instructions with the pipeline, and the flow carries them in each task's context, so a later node's `start` needs no read (decision 10).
  - A stage of the repository's own whose `changes` is `none` is handled as review is: its changes are discarded, its `partial` summary is its next run's notes, and its wrap-up reports what it did. Its prompt says so in the frame.
  - A working built-in's file may add declared outputs (decision 5); the plan's and the route's may not.
  - Codeman's labels, a custom stage's too, are still created by GitHub when a task first gets them; `setState` now clears the pipeline's own stage labels as it clears Codeman's.
  - The panel and the run comment render the instructions' paths inert, as other repository text, so GitHub shows them without code formatting; the log shows them in backticks.
  - The e2e runtime copies `stages/` into its checkout of Codeman, as it copies `AGENTS.md`.
- Step 7, locally on 2026-12-01, with no Docker profile: `pipeline/extends-code` and `pipeline/custom-preview-after-review` pass in the simulator, and `pipeline/one-run-route-to-review` still passes. The first run of `extends-code` showed that a change the stage's paths drop starts the fix pass, which the scripted model must answer, and that the run comment shows the instructions' paths inert, without backticks: both scenarios now say so (`f3bdcbc`).
- Step 9: the whole e2e suite passed on GitHub Actions on 2026-12-04.
