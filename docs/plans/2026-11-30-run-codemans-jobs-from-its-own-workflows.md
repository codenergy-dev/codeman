---
status: completed
created_at: 2026-11-30T13:40:00-03:00
updated_at: 2026-12-02T17:58:00-03:00
commit: 2b99de7
---

# Run Codeman's jobs from its own workflows

## Goal

Codeman's jobs live in reusable workflows of Codeman's own repository, `select.yml` and `task.yml`, which a repository calls pinned by full commit SHA. The templates become thin callers, the `CODEMAN_COMMIT_SHA` variable goes, and the backend admits only tokens of Codeman's own workflows. What tasks do stays exactly as it is.

## Context

- This is child plan 1 of the [umbrella plan to declare the task pipeline](2026-11-29-declare-the-task-pipeline.md). Its decisions come from there, answered by the responsible person on 2026-11-29 and 2026-11-30: decision 1 (Codeman's machinery in reusable workflows that Codeman publishes), decision 2 (`CODEMAN_COMMIT_SHA` dropped, the commit pinned in each `uses:` and checked from `job.workflow_sha`), decision 3 (Codeman enforces its machinery, and teaches and warns about the rest) and decision 8 (validation).
- Today `templates/codeman.yml` and `templates/codeman-task.yml` hold every job. Each job that runs Codeman checks `CODEMAN_COMMIT_SHA` and checks Codeman out at it ([runs and jobs](../runs/runs-and-jobs.md#codemans-commit)).
- A called workflow runs with the caller's `github` context and sees the caller repository's variables ([variables reference](../web/github/variables-reference.md)). A job learns its own workflow's repository and commit from `job.workflow_repository` and `job.workflow_sha`, on github.com only ([contexts](../web/github/contexts-reference.md)).
- `secrets: inherit` works only within one organization or enterprise, so a pipeline that calls Codeman's workflows passes their secrets by name ([reuse workflows](../web/github/reuse-workflows.md)).
- Plan 2 turns `task.yml` into per-stage nodes. This plan keeps its jobs as they are, and passes the task as one JSON input, so that nodes can pass it along unchanged.

## Decisions

None open: the umbrella plan answers them. The choices below are implementation details with an obvious default, recorded so that the review can see them.

### Answered

Moving the jobs into Codeman's workflows took two things away from a repository's files. The responsible person answered both on 2026-11-30 (umbrella plan, decisions 9 and 10):

1. **The agent's tools: a hook only.** `task.yml` takes an optional `setup` input, the folder of a composite action of the repository's own. The `agent` job checks it out from the run's commit of the default branch with a sparse checkout, copies it to `.codeman/setup`, runs `uses: ./.codeman/setup` before the jail as the runner's user, and removes it before the agent's copy. The agent and apply steps get its folder as `setup-action`, and the change policy drops the agent's changes under it whatever `.codemanignore` says; the agent's prompt names it. No `tools:` shortcut, now or in plan 4. What it runs is the maintainer's responsibility (risk 3).
2. **The agent's runner: an input for the agent job only.** `task.yml` takes an optional `runner` input, `ubuntu-26.04` by default, for the `agent` job's `runs-on`; the jobs that hold keys stay on `ubuntu-26.04`. The job's first Codeman step, `check-runner`, checks the jail's prerequisites (Linux, the programs in root's directories, `sudo` without a password with `useradd`, namespaces with mounts) and fails naming each one missing. The risks of self-hosted and persistent runners are documented as the maintainer's responsibility.

The templates show both, commented out.

## Design

### Files

| File | Holds | Calls |
| --- | --- | --- |
| `templates/codeman.yml` | The triggers, the permissions, a `select` job and a `task` matrix | `codenergy-dev/codeman/.github/workflows/select.yml@<sha>`, then `./.github/workflows/codeman-task.yml` per task |
| `templates/codeman-task.yml` | The pipeline: for now one job | `codenergy-dev/codeman/.github/workflows/task.yml@<sha>` |
| `.github/workflows/select.yml` | Today's `forward-review`, `select` and `dispatch`, with their conditions and groups | – |
| `.github/workflows/task.yml` | Today's `open-key`, `agent`, `close-key`, `apply`, `release-pod` and `next-run` | – |

### Interfaces

- `select.yml` takes `template-version` and the App's private key. It reads a manual run's inputs from `github.event.inputs`, as `next-run` already does. Its outputs are `action` and `tasks`.
- `task.yml` takes `task`, the task's JSON from `select`, and `template-version`, and the six secrets by name.
- Each entry of `select`'s `tasks` keeps today's fields, with `number` instead of `task`, and gains `title` (for the job's name) and `codeman-commit` (the commit `select` ran).
- The templates pass `template-version` to Codeman's workflows, which pass it to the action, so a template copied from another commit still fails with the message that says to copy the templates again. The template version becomes 6.

### Codeman's commit

- Each job that runs Codeman checks, before it checks Codeman out:
  1. `job.workflow_repository` is `codenergy-dev/codeman`, and `job.workflow_sha` is a full SHA;
  2. `job.workflow_sha` is a commit of `codenergy-dev/codeman`'s `main`, compared through the REST API as today;
  3. in `task.yml`, `job.workflow_sha` equals the task's `codeman-commit`: one Codeman commit per run.
- It warns, without failing, when the ref of `job.workflow_ref` is not that full SHA: a tag or a branch.
- It then checks Codeman out at `job.workflow_sha` into `.codeman/action`, and runs `uses: ./.codeman/action`, as today.
- The templates name the commit with the placeholder `<codeman-commit-sha>`, which GitHub cannot resolve, so a run fails at its start until it is replaced.

> [!NOTE]
> The check that the commit is on `main` runs inside the workflow it checks. It catches a commit pinned by mistake, such as one from a fork's pull request, but a malicious commit's workflows could leave it out. The maintainer checks the SHA before pinning it ([choose Codeman's commit](../installation/setup.md#choose-codemans-commit)).

### Backend

- The attribute condition adds `assertion.job_workflow_ref.startsWith('codenergy-dev/codeman/.github/workflows/')`, and keeps the check of `workflow_ref`. A job of the maintainer's own in the pipeline, even with `id-token: write`, cannot reach the backend.
- The mapping adds `attribute.job_workflow_ref=assertion.job_workflow_ref`: Google requires a mapping for each field a condition reads ([attribute condition](../web/google-cloud/configure-workload-identity-federation-with-deployment-pipelines.md#define-an-attribute-condition)).
- `startsWith` is a standard CEL function ([CEL's language definition](../web/cel-expr/cel-spec-doc-langdef-md-at-3dd8162.md)). Google takes conditions as CEL, and points to CEL's standard definitions for the functions its expressions use ([Workload Identity Federation](../web/google-cloud/workload-identity-federation.md#attribute-mappings), [attribute conditions](../web/google-cloud/workload-identity-federation.md#attribute-conditions)); its pages show no `startsWith` example, so the change of the condition is tested on a provider of its own first ([backend maintenance](../installation/backend-maintenance.md#change-the-attribute-condition), step 3).
- The order of the upgrade: the new files work under the old condition, but the new condition refuses the old files' jobs. So the condition is tightened last ([upgrading](../installation/upgrading.md#codemans-workflows-pinned-by-sha)).

### e2e

- The simulator resolves `owner/repo/.github/workflows/<file>@<ref>` to that repository's file at that commit on the fake, nests called workflows, gives each job `job.workflow_ref`, `job.workflow_sha`, `job.workflow_repository` and `job.workflow_file_path`, and gives each job's OIDC token `job_workflow_ref` and `job_workflow_sha`.
- The world puts Codeman's workflows in Codeman's repository on the fake, and copies the templates with the placeholder replaced by that repository's commit.
- The fake Google's condition also requires the prefix on `job_workflow_ref`.
- act 0.2.89's `job` context has only `status`, `container` and `services`. The act driver writes Codeman's workflows into act's cache, where act reads a remote reusable workflow, with the `job.workflow_*` expressions replaced by their values. It is one more of [act's limits](../development/e2e/suite.md#acts-limits).

## Steps

1. **Plan.** This file. Done when committed.
2. **Third-party documentation.** Refresh `docs/web/github/contexts-reference.md` with the `job` context's workflow identity and the full availability table, and record CEL's `startsWith` and act's `reusable_workflow.go`. Done when the pages are saved by command, per `docs/web/tools/`.
3. **Codeman's workflows.** `.github/workflows/select.yml` and `task.yml`, with the checks above. Done when every job keeps today's permissions, secrets, conditions and groups, and `src/templates.test.ts` checks them.
4. **Thin templates.** `templates/codeman.yml` and `codeman-task.yml`, template version 6, `select`'s new task fields, `CODEMAN_COMMIT_SHA` gone from the code. Done when `npm test`, `npm run lint` and `npm run typecheck` pass, and `dist/` is rebuilt.
5. **e2e.** The simulator, the world, the fake Google and the act driver run the new structure; their unit tests cover remote and nested calls, the `job` context and the condition. Done when `npm test` passes and the plan-only happy path passes locally.
   - 2026-11-30: `npm test` passes. The local run of `happy-path/openrouter-plan-only` did not start: twice, building the runner's image waited for Docker Hub's metadata until stopped, before any scenario ran. The suite on GitHub Actions is the remaining check of this step.
   - 2026-12-02: the first suite on GitHub Actions failed 26 scenarios, all on their chain's `max-runs`. A run for the App's own label or comment skips every job of `select.yml`, and a call whose jobs all skipped concludes success, so the engine counted it. Since `143dd38`, a run counts only when a job in it ran: `happy-path/openrouter-to-done` and `failures/agent-exit` then passed locally, and the whole suite passed on GitHub Actions.
6. **Answers 9 and 10.** The setup hook and the `runner` input, with the change policy's protection, `check-runner`, their tests (`src/policy.test.ts`, `src/steps/runner.test.ts`, `src/prompt.test.ts`, `src/templates.test.ts`) and docs. Done when `npm test` and the linter pass.
7. **Docs.** Runs and jobs, secrets, risks, setup, backend maintenance, upgrading (version 6), the development guide, the e2e docs, the glossary, the README and every other page that names `CODEMAN_COMMIT_SHA`. Done when no page names the variable but the upgrade entries, the risk that says it is gone, and older plans.
8. **Complete.** Set this plan `completed`, once the e2e suite passed on GitHub Actions (step 5).

All steps are done (`5e73d25`, `4bfb317`, `23ab2db`, `143dd38`).

## Out of scope

- Nodes, entries, idle nodes and several stages per run: plan 2.
- Stage instructions as Markdown, checks, team mode: plans 3 to 5.
- GitHub Enterprise Server, whose `job` context lacks the workflow identity.
- Running the full e2e suite: the responsible person runs it on GitHub Actions.
