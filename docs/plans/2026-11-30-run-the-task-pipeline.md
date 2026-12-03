---
status: completed
created_at: 2026-11-30T16:55:00-03:00
updated_at: 2026-12-03T10:36:00-03:00
commit: e0779d5
---

# Run the task pipeline

## Goal

The repository's `codeman-task.yml` becomes the graph Codeman runs: one node per stage, each a call to Codeman's `stage.yml`. `select` reads it, validates it, and resumes each task at the right node. The task record keeps each node's status, outputs and runs. The default pipeline reproduces today's flow with the built-in stages.

## Context

- This is child plan 2 of the [umbrella plan to declare the task pipeline](2026-11-29-declare-the-task-pipeline.md). Its decisions come from there: decision 1 (a literal GitHub Actions workflow), 3 (enforce the machinery, teach the rest), 5 (entries, `select` reads the pipeline with the in-house YAML reader), 6 (tasks in flight are replanned or relabeled by hand), 7 (team mode reserved) and 8 (validation).
- [Plan 1](2026-11-30-run-codemans-jobs-from-its-own-workflows.md) moved the jobs into `select.yml` and `task.yml`, pinned by SHA, and passes the task to the pipeline as one JSON input.
- Today `select` picks one stage per task and run (`chooseTask`, `routing` in `src/steps/select.ts`), and `apply` moves the task to the next stage (`src/steps/apply.ts`), in the fixed order of `src/stages.ts`.
- A called workflow's outputs may read `inputs` ([contexts](../web/github/contexts-reference.md)). Workflows accept YAML anchors and aliases ([reusing workflow configurations](../web/github/reusing-workflow-configurations.md#yaml-anchors-and-aliases)).

## Decisions

None open: the umbrella plan answers them. The choices below are implementation details with a sensible default, recorded for the review.

1. **Two branches.** The work does not fit one branch coherently, so it is split. The split differs from the one the brief suggested, because the graph's nodes, the template and idle nodes only make sense together, while running several stages in one run is a change of its own (claims, contexts refreshed between nodes, pods kept between nodes):
   - `features/run-the-task-pipeline` (this plan): the YAML reader, the graph, its validation, entries, the resume point, the record per node, `stage.yml` nodes with their decision job, idle nodes, recording answers and accepting workflows before the pipeline, the default pipeline. **One node works per run**, as one stage did before: behavior stays today's.
   - `features/run-several-stages-per-run` (its own plan, `2026-11-30-run-several-stages-per-run.md`, on that branch, cut from this one): the nodes after the resume point work in the same run, until one stops the flow; the claim's leg ends with the last node; kept pods stay leased between nodes; answers and accepts go on to the resume point in the same run.
2. **Nodes are named by their stage.** Stage names are unique in a pipeline, so the record, the task's JSON and the messages name a node by its stage. The job id only shapes the graph.
3. **`stage.yml` replaces `task.yml`**, one stage per call. A first job, `start`, decides whether the node works and emits `works`; every other job needs it. It holds no secret and no token. In this branch a node works when it is the task's resume point.
4. **Outputs.** `status` is the node's status in this run, or `idle`. `result` is the JSON of the node's outputs: `apply`'s when it worked, else the value `select` passed in the task's `results`, through `inputs`.
5. **Recording answers and accepting workflows run in `select.yml`**, in a `settle` job after `select`, with the tokens `apply` used for them, then end the claim and start the next run. They are not nodes. The pipeline gets only the tasks a node works on. In the next branch the task goes on to its resume point in the same run.
6. **Triggers and the resume point.**
   - `new` (no record) and `replan` go to the plan node; `decisions` (a ready task), `fix` (a `/codeman fix` or a review requesting changes) and `changes` (review asked for changes) to their entry nodes.
   - Without a trigger, the task resumes at the first of the record's `next` nodes: the node that stopped (`partial`, `blocked`, out of time or budget, awaiting workflows), or the next one to work.
   - A trigger starts a **leg**: its entry node and the nodes after it in the graph. The route keeps the routed nodes it chose; the others are dropped from the leg.
   - Review's `changes` sets the next leg at the `changes` entry, in the next run. Plan always ends its leg: its decisions, or none, lead to `decisions`.
   - `continue` on a task with nothing next (done, or blocked before any leg) starts the `decisions` leg. Before, `continue` on a done task ran code.
7. **What `select` enforces.** Errors name the file and line, go to the log, to the panel of each task the run would start, and fail `select`:
   - `codeman.yml` has exactly one job that calls a pipeline: `./<workflows dir>/<file>` or `owner/repo/.github/workflows/<file>@<ref>`;
   - each job's `needs` names jobs of the pipeline, without a cycle;
   - a Codeman node calls `stage.yml`; `team.yml` and `check.yml` are refused as not available yet; any other of Codeman's workflows is unknown;
   - every Codeman ref is a full commit SHA, the same in every node, and equal to `select`'s own commit when it is known;
   - each node has a `stage`, a built-in name, used once; its `entry` lists known triggers;
   - each trigger has exactly one entry node; `new` and `replan` are on the plan node; `decisions`, `fix` and `changes` are on neither plan nor review;
   - review exists, comes after every other node but plan, and nothing of Codeman's comes after it: it has the last word;
   - every node is reachable from an entry, or it would never work.
8. **The record, version 3.** `nodes` maps each stage to its `status`, `outputs` (`report`, and the route's choice) and `runs`. `next`, `trigger` and `last` replace `stage`, `route` and `handoff`. Each node's `runs` replaces the top-level runs and review's rounds: a node's runs in a row that did not finish it, review's `changes` included; a maintainer's request starts every count over. Older records are refused: the panel says to replan the task or relabel it by hand; a replan starts a new record.
9. **The route chooses among the graph's routed nodes** of its leg, in the pipeline's order, and must end with review. Its prompt lists only them.
10. **A pipeline in another repository** is read through the platform's interface (`readPublicFile`), at the ref `codeman.yml` pins; a ref that is not a full SHA gets a warning.
11. **Idle nodes run one small job.** A node whose jobs are all skipped may show as skipped and skip the nodes after it, which is unverified; so `start` always runs. Starting no runner for idle nodes is an optimization to verify on the maintainer's test repositories.

## Steps

1. **Plan.** This file. Done when committed.
2. **YAML reader.** Anchors and aliases, flow sequences with quoted items, block scalars, single- and double-quoted strings with escapes, general plain scalars such as `${{ inputs.task }}`, wider keys. Settings read as before. Done when `src/yaml.test.ts` covers each addition and `npm test` passes.
3. **The graph.** `src/pipeline.ts`: find the pipeline in `codeman.yml`, read and validate it, entries, legs. Done when its unit tests cover every rule above.
4. **Record and flow.** Record version 3, `apply` per node, the resume point in `select`, the route's choice from the graph, older records refused, `select` reading the pipeline. Done when `npm test` passes, with flow tests for a pipeline without route and an invalid one.
5. **Workflows and templates.** `stage.yml` with `start`, `settle` in `select.yml`, the default pipeline with anchors, template version 7. Done when `src/templates.test.ts` checks them and `dist/` is rebuilt.
6. **e2e.** The simulator runs the nodes; scenarios for a pipeline without route and an invalid pipeline. Done when the unit tests of the simulator pass and the scenarios validate.
7. **Docs.** `docs/tasks/pipeline.md`, and stages, lifecycle, runs and jobs, glossary, profiles, upgrading, the docs index. Done when they match the code.
8. **Complete.** Set `completed` once the e2e suite passed on GitHub Actions.

## Progress

- 2026-11-30: steps 1 to 7 are done (`5372e61` to `5884378`). `npm test`, `npm run lint` and `npm run typecheck` pass, but for `src/gateway/bootstrap.test.ts`'s python3 download, which fails on this machine at `e0779d5` too. `dist/` is rebuilt.
- Choices made while building, within the decisions above:
  - `stage.yml` takes the template version from the task's context, where `select` writes it: `select` checks the pipeline file itself, so the nodes carry no `template-version`.
  - `select.yml`'s output for the settle job is `to-settle`: a job output named like the job would confuse readers of the file.
  - A node that stops before its own logic runs, as without a key, keeps its leg in the record, so `/codeman continue` resumes it there.
  - `select` writes the refusal of a pipeline, or of an older record, on the panel once, and keeps an older record's hidden block, so the comments it had handled stay handled.
  - The e2e `push` action pins `<codeman-commit-sha>` in the files it pushes, so a scenario can install a pipeline of its own.
- Step 6, locally on 2026-11-30: `pipeline/invalid-refused` and `pipeline/without-route` pass in the simulator. The first try of `invalid-refused` showed that GitHub refuses at a run's start a node that calls a missing workflow, or grants its jobs less than they ask for, before `select` runs: the scenario now breaks only Codeman's own rules, and `docs/tasks/pipeline.md` says which checks are GitHub's. Each node run brings several label and comment runs, so `without-route` allows 40 runs in its chain.
- Step 8, on GitHub Actions on 2026-12-02: the first suite failed the two scenarios that run under act, `security/set-env-in-agent-output.act` and `pods/ollama-keep-and-release.act`. An idle node skips `open-key`, whose outputs act gives as their unevaluated text, so `close-key` ran, failed and stopped the run. Since `8787e0f`, `close-key` also asks for `start`'s `works`; the former then passed locally, and the whole suite passed on GitHub Actions on 2026-12-03.
- After completion, on 2026-12-03: the pull request's CI failed the unit tests that run `select`. On a pull request, `actions/checkout` leaves HEAD detached at the merge commit, so `select` took it for its own commit and refused the fake repositories' pipelines, which pin a fake one. Since `7a18058`, `select` gets Codeman's commit from its services: the action reads the checkout, tests set it.

## Out of scope

- Several stages per run, claims per leg, pods kept between nodes: the next branch.
- Stage instructions as Markdown and custom stages (plan 3), checks (plan 4), team mode (plan 5).
- Migrating older records (decision 6).
