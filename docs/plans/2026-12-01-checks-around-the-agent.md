---
status: completed
created_at: 2026-12-02T09:10:00-03:00
updated_at: 2026-12-04T14:02:00-03:00
commit: 591b7bf
---

# Checks around the agent

## Goal

A pipeline can check a task without an LLM, and run the repository's own commands around an agent: `check.yml` nodes (`merge`, `ci`, `run`), a `when` input on every node, a built-in `resolve-conflicts` stage that commits a real merge, and `before` and `after` hooks on stage nodes, whose failures go back to the agent through the fix pass. Every repository command runs in the agent's jail, never next to a secret.

## Context

- This is child plan 4 of the [umbrella plan to declare the task pipeline](2026-11-29-declare-the-task-pipeline.md), on a branch cut from the [plan for stage instructions as Markdown](2026-12-01-stage-instructions-as-markdown.md). Its decisions come from there: decision 3 (Codeman enforces its machinery, teaches the rest), decision 9 (no `tools:` input: the agent's tools come from the `setup` hook of [plan 1](2026-11-30-run-codemans-jobs-from-its-own-workflows.md)), and the design's idle nodes ("checks run on every run").
- [Plan 2](2026-11-30-run-the-task-pipeline.md) reserved `check.yml`: `select` refuses it as not available yet. [Plan 2b](2026-11-30-run-several-stages-per-run.md) made each node decide, in a transaction on the task's claim, whether it works: the node due next works, admitted on demand; the last node of the leg ends the claim.
- The agent runs in a jail as `codeman-agent` (`src/sandbox.ts`), and gets one fix pass when its output or its changes would be refused (`src/steps/supervise.ts`, `fixPrompt` in `src/prompt.ts`).
- `apply` commits through the Git Data API, whose `POST /git/commits` takes several parents for a merge commit ([Git commits](../web/github/rest-api-endpoints-for-git-commits.md)).

### What the maintainer asked (umbrella plan and conversation)

- A merge check that finds conflicts early, and a `resolve-conflicts` agent node that works only when it found them.
- A check of the pull request's CI that waits for it, as `awaiting-workflow` waits for workflows.
- `before` hooks whose output the agent gets, and `after` hooks whose failure goes back to the agent through the fix pass, up to `attempts` times; both only in the jail, as the agent, with its environment.
- Check nodes that run a repository command in a job with no secrets, in the jail too.
- Codeman enforces what is its own, and teaches the rest. Repository commands' output is untrusted text: quoted and cut wherever it goes.

## Decisions

None needs the maintainer before work starts. These are the defaults this plan takes, recorded for the review.

1. **What a check node is.** A job that calls `check.yml`, with `check: merge`, `ci` or `run`. It is no stage: it is not in the record, not in a leg, and not routed. Legs pass through it, as through a job of the repository's own. Its `start` job reads the task's claim: it works when the claim is this run's and its leg has not ended; it is idle otherwise, with `status: idle` and `result: {}`. No admission: it runs no LLM. Its result is not recorded, since a check works whenever a later node of the run could read it.
2. **Its jobs and permissions.** `start` holds only `id-token: write` (the claim) and runs no repository code. `api-check` (`merge`, `ci`) holds read permissions only: `contents`, `pull-requests`, `checks`, `statuses`. `run-check` holds `contents: read`, no secret, no OIDC token, and checks out without persisting credentials. `finish`, only when the check stops the leg, holds `id-token: write` and `actions: write`, and runs no repository code.
3. **Outputs.** `status` is `passed`, `failed`, `waiting` (`ci` only) or `idle`; `result` is a JSON object of what the check found.
4. **A failed check never stops the flow.** The pipeline decides with `when`. Stopping would need the task's record and labels written, so the App's key in the check's workflow, for something `when` already does. No `stop-on-failure` input.
5. **`merge`.** No branch yet: passed. With an open pull request whose mergeability GitHub knows, that answer; with conflicts, or without a pull request, or while GitHub computes it, `git merge-tree --write-tree` on a checkout lists the paths. Git runs with `GIT_CONFIG_NOSYSTEM=1` and `GIT_CONFIG_GLOBAL=/dev/null`, so only the checkout's own `.git/config`, written by `actions/checkout`, is read: no merge driver, filter or hook can be named by the repository's content. `result`: `conflicts` (boolean), `paths`, `source` (`pull-request` or `merge-tree`), `base` and `head`.
6. **`ci`.** No pull request: passed. Otherwise the check runs and commit statuses at the branch's head. While any is pending, the job polls every 30 seconds for up to `wait-minutes` (10 by default); still pending, the check is `waiting`. A head with no check yet is polled for one minute, then passes. A failure (a check run concluded `failure`, `timed_out`, `cancelled` or `action_required`; a status `failure` or `error`) makes the check `failed`, an output (decision 4). `result`: `pending`, `failed`, `passed` (names, at most 50 each), `head`.
7. **`waiting` stops the leg.** `finish` ends the claim: the nodes not started yet are idle. It starts no run, unless another run wanted the task meanwhile: CI may stay pending for long, and a loop of runs would poll it. A later run (the schedule, a comment, another task's run) resumes the task, and the check runs again. A pod the previous node kept idles out.
8. **`run`.** `with.run` is the command; `timeout-minutes` (10 by default) its limit. It runs on the task branch's head, in the agent's jail, as `codeman-agent`, with the agent's environment and PATH. No branch: passed. `result`: `exit-code`, `timed-out`, `output` (its last 4000 characters).
9. **`when`.** An input of `stage.yml` and `check.yml`, a string GitHub evaluates, `true` by default. `false`, `0`, `null` and the empty string are false. A node whose `when` is false is idle in this run, and keeps its recorded outputs. When it is the node due next, it is skipped: the next node of its leg becomes due, admitted on demand; when none is, its `start` ends the claim. The record does not change: a later node's `apply` moves it on, and a node skipped at the end of its leg stays due for the next run. `select` refuses `when` on a node that lists an `entry`, whose trigger the skip would lose.
10. **The built-in `resolve-conflicts` stage.** Unrouted, in no default pipeline. In its agent job, Codeman (not the agent) starts the merge of the default branch's head into the task branch with `git merge --no-commit`, under the git configuration of decision 5, and copies that working copy to the agent. The agent resolves the conflicts and commits nothing itself. The fix pass tells it which conflicted paths still hold markers. `apply` creates a commit whose parents are the task branch's head and the default branch's head the job saw, through the Git Data API, after these checks:
    - the second parent is the head the agent job recorded, and a commit of the default branch now;
    - no conflict marker is left in a conflicted path;
    - every changed path either equals the default branch's head (it comes from the merge) or is a resolution the stage's change policy allows;
    - no path under the workflows directory changes: updating such a path needs the App's `workflows` permission, which `apply` does not hold. Such a merge stops `blocked`, and says to merge by hand;
    - every path the merge brings is a regular file.
    Otherwise the run ends `blocked`, with the reason: a merge is never faked with a plain commit, nor committed half-resolved. With nothing to merge (the default branch's head is already in the branch), the stage reports `skipped`.
11. **Hooks.** `before` and `after` inputs of `stage.yml`, one command per line, run by `bash -c` in the jail as `codeman-agent`, in the agent's working copy, with its environment, each within `hook-minutes` (10 by default). Their time comes out of the agent's minutes, so the job keeps its timeout.
    - `before` hooks run before the agent's first session; their exit codes and cut outputs go in its task file. A failure does not stop the agent.
    - `after` hooks run after each session that ends with time left. A failure goes into the fix pass, with the other problems, up to `after-attempts` passes (2 by default); a fix pass for the output alone stays one. They are refused on a node whose stage commits nothing.
    - Their changes are the agent's, checked as such.
    - Outputs are untrusted: in prompts, the last 4000 characters in a fence longer than any backtick run in them; in the run comment, the command, exit code and time, and the last 1000 characters, rendered inert.
12. **Templates.** `templates/codeman-task.yml` shows a merge check, `resolve-conflicts` with `when`, and an `after` hook, commented out: the default pipeline keeps today's behavior, and the template version stays 7, since files of version 7 work unchanged.

## Steps

1. **Plan.** This file. Done when committed.
2. **Third-party documentation.** git's `git-merge-tree`, `git-config` (environment) and `gitattributes` (merge drivers, filters); GitHub's check runs and commit statuses; the `mergeable` facts of pull requests. Done when saved by command, per `docs/web/tools/`.
3. **Pipeline.** `src/pipeline.ts` reads check nodes and `when`, validates them (check kind, `run`, `when` on entries, `after` on stages that commit nothing). Done when its unit tests cover each rule.
4. **`when`.** `start` skips a due node whose `when` is false (`src/claims.ts`, `src/steps/start.ts`); a later node's leg follows the record past a skipped node. Done when unit and flow tests pass.
5. **Checks.** `src/checks.ts` and the `check` step: merge, ci, run, the claim decision and the stop. `.github/workflows/check.yml`. Done when unit tests cover each check, and a flow test waits on CI, then passes.
6. **Hooks.** The jail runs a hook (`src/sandbox.ts`); the agent step runs them, the fix pass takes after-hook failures up to `after-attempts`; the manifest carries them, the run comment shows them. Done when unit tests and a flow test of an after hook failing once pass.
7. **`resolve-conflicts`.** `stages/resolve-conflicts.md`, the merge prepared in the agent job, the merge commit in `apply` with its checks, the fake GitHub's two-parent commits. Done when unit tests and a flow test of merge check, then `resolve-conflicts`, pass.
8. **Templates and `dist/`.** Done when `src/templates.test.ts` passes and `dist/` is rebuilt.
9. **e2e.** Scenarios without a Docker profile: `checks/merge-check-resolves-conflicts` and `checks/after-hook-fix-pass`. Done when both pass locally.
10. **Docs.** `docs/tasks/checks-and-hooks.md`, pipeline, agent, runs and jobs, security, glossary, the index and the upgrade guide. Done when they match the code.
11. **Complete.** Set `completed` once the e2e suite passed on GitHub Actions.

## Out of scope

- A `tools:` input (umbrella decision 9).
- Stopping the flow on a failed check (decision 4), and recording checks' results in the task record.
- Starting a run when the CI finishes: Codeman has no event for it.
- Team mode (plan 5).

## Progress

- 2026-12-02: steps 1 to 8 and 10 are done (`837ab79` to `f4d0a9f`); the scenarios of step 9 are written (`e9aefae`). `npm test`, lint and typecheck pass, but for `src/gateway/bootstrap.test.ts`'s python3 download, which fails on this machine before these changes too.
- Choices made while building, within the decisions above:
  - `when` is a string input, read as GitHub casts an expression's value; `action.yml` gives it `true` by default.
  - A check's `start` also reads the task branch's and the default branch's heads, with `contents: read`, so its other jobs need no token beyond their own reads.
  - With `mergeable: false`, the merge check trusts GitHub and lists the paths with `git merge-tree` when the checkout allows it; GitHub's fake on e2e answers `null`, so the e2e scenario takes the `merge-tree` path.
  - `timeout-minutes` and `wait-minutes` are at most 60, which `select` checks, since GitHub's expressions cannot add them to a job's timeout: the check jobs time out at 75 minutes.
  - `after-attempts` is 0 to 5, and `hook-minutes` 1 to 60. A hook starts only with 30 seconds of the agent's time left besides the two minutes of a fix pass. After hooks run once more after the last pass, so the run comment shows how they ended.
  - The fix pass now loops: the output's and the changes' problems get the first pass, failing after hooks up to `after-attempts`.
  - `resolve-conflicts` is a stage Codeman publishes outside the default pipeline (`PACKAGED_STAGES` in `src/stages.ts`): its label is `codeman:resolve-conflicts`, it is unrouted, and a repository's file of its name narrows it as a built-in's does.
  - The merge's paths that equal the default branch's head are exempt from the stage's change policy, since they are the default branch's; a resolution the policy would drop refuses the merge.
  - A merge is never moved onto a branch head that moved during the run.
  - `templates/codeman.yml` grants `checks: read` and `statuses: read`, which a `ci` check's job asks for: GitHub refuses a run whose called jobs ask for more than their caller grants. The templates stay version 7: files of version 7 keep working.
  - The e2e world installs `check.yml` with Codeman's other workflows.
- Step 9, locally on 2026-12-02, with no Docker profile and `--no-build` (building the runner's image waited on Docker Hub's metadata until stopped, as in plan 1): `checks/after-hook-fix-pass` passed at once. `checks/merge-check-resolves-conflicts` first found that `open-key` refused a later node's ledger run ID when its stage's name holds a hyphen or a digit, a bug since plan 2b that custom stages such as `resolve-conflicts` reach; fixed in `c2c23b8`, it then passed. `pipeline/one-run-route-to-review` still passes.
- Also fixed: a linter finding in `e2e/fakes/github/git.test.ts` from before this branch (`feeb176`).
- Step 11: the whole e2e suite passed on GitHub Actions on 2026-12-04.
