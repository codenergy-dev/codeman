---
title: Contexts reference
url: https://docs.github.com/en/actions/reference/workflows-and-actions/contexts
created_at: 2026-10-13T20:48:00-03:00
updated_at: 2026-12-23T15:20:00-03:00
tool: docs/web/tools/github.md
---

# Contexts reference

GitHub's reference of the contexts is too large to keep here (about 110 KB). These are the facts Codeman relies on, from the page's Markdown source (`https://docs.github.com/api/article/body?pathname=/en/actions/reference/workflows-and-actions/contexts`).

## Context availability

Each workflow key may use only some contexts:

| Workflow key | Contexts | Special functions |
| --- | --- | --- |
| `concurrency` (the workflow's) | `github`, `inputs`, `vars` | None |
| `env` (the workflow's) | `github`, `secrets`, `inputs`, `vars` | None |
| `jobs.<job_id>.concurrency` | `github`, `needs`, `strategy`, `matrix`, `inputs`, `vars` | None |
| `jobs.<job_id>.env` | `github`, `needs`, `strategy`, `matrix`, `vars`, `secrets`, `inputs` | None |
| `jobs.<job_id>.if` | `github`, `needs`, `vars`, `inputs` | `always`, `cancelled`, `success`, `failure` |
| `jobs.<job_id>.name`, `jobs.<job_id>.runs-on`, `jobs.<job_id>.timeout-minutes` | `github`, `needs`, `strategy`, `matrix`, `vars`, `inputs` | None |
| `jobs.<job_id>.outputs.<output_id>` | `github`, `needs`, `strategy`, `matrix`, `job`, `runner`, `env`, `vars`, `secrets`, `steps`, `inputs` | None |
| `jobs.<job_id>.secrets.<secret_id>` | `github`, `needs`, `strategy`, `matrix`, `secrets`, `inputs`, `vars` | None |
| `jobs.<job_id>.steps.env`, `jobs.<job_id>.steps.run`, `jobs.<job_id>.steps.with` | `github`, `needs`, `strategy`, `matrix`, `job`, `runner`, `env`, `vars`, `secrets`, `steps`, `inputs` | `hashFiles` |
| `jobs.<job_id>.steps.if` | `github`, `needs`, `strategy`, `matrix`, `job`, `runner`, `env`, `vars`, `steps`, `inputs` | `always`, `cancelled`, `success`, `failure`, `hashFiles` |
| `jobs.<job_id>.strategy` | `github`, `needs`, `vars`, `inputs` | None |
| `jobs.<job_id>.with.<input_id>` | `github`, `needs`, `strategy`, `matrix`, `inputs`, `vars` | None |
| `on.workflow_call.inputs.<inputs_id>.default` | `github`, `inputs`, `vars` | None |
| `on.workflow_call.outputs.<output_id>.value` | `github`, `jobs`, `vars`, `inputs` | None |

- A job's `if` is evaluated by GitHub Actions, and the job is sent to a runner only when it is true (the example before the table).
- The listed contexts are available only for the given key, and may not be used anywhere else (the paragraph before the table). The table has no row for a step's `uses`, so it takes no context: the action a step runs cannot come from a variable, while its `with`, `env` and `run` can use `vars`.

## `job` context

- `job` holds information about the running job, and changes for each job of a run; any step may read it (the section's table, row `job`).
- **Workflow identity.** Four properties name the workflow file that defines the job (the section's table):
  - `job.workflow_ref`: its full ref, such as `octo-org/octo-repo/.github/workflows/deploy.yml@refs/heads/main`. For a job written directly in the run's workflow, it equals `github.workflow_ref`; for a job of a reusable workflow, it names the reusable workflow's file.
  - `job.workflow_sha`: the commit of that file.
  - `job.workflow_repository`: the `owner/repo` that holds that file.
  - `job.workflow_file_path`: the file's path in that repository, such as `.github/workflows/deploy.yml`.
- None of the four is available on GitHub Enterprise Server (the table, and the note of "Example usage of `job` context workflow identity").
- A reusable workflow may check out its own source with `repository: ${{ job.workflow_repository }}` and `ref: ${{ job.workflow_sha }}`, rather than the caller's repository ("Example usage of `job` context workflow identity").
- The table above lists `job` only in step keys and job outputs: a job's `if`, `name`, `with` or `concurrency` cannot read it.

## `vars` context

- `vars` holds the configuration variables set at the organization, repository and environment levels, as one mapping of names to values ("`vars` context", and its example contents). It has no key per level: a name resolves to one value, by the [precedence](variables-reference.md#configuration-variable-precedence) of the levels.

## `secrets` context

- `secrets` holds the names and values of the secrets available to a workflow run, and always includes `GITHUB_TOKEN` (the section's opening paragraphs).
- The context is the same for each job of a workflow run, and any step of a job can access it (the section's table, row `secrets`).
- The page does not say which secrets reach the runner of a job that does not reference them.

## `needs` context

- `needs` holds the outputs and result of each job defined as a **direct** dependency of the current job, by job ID: `needs.<job_id>.outputs.<output name>` and `needs.<job_id>.result` (`success`, `failure`, `cancelled` or `skipped`) (the section's opening paragraph and table).
- It does not include implicitly dependent jobs, such as the dependencies of a dependency (the section's opening paragraph). So a job that reads another job's outputs lists that job in its own `needs`, even when it already depends on it through a job in between.
