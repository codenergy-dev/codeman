# Stage instructions

Each [stage](stages.md) has instructions: a Markdown file whose body tells its agent what to do, and whose front matter is the stage's contract, what it may change, report and record. Codeman publishes its built-in stages as files; a repository overrides them, extends them, or adds stages of its own. This page says where the files are, which one a node reads, what a contract holds, and what Codeman adds around the body, which no file can change.

## The files

| File | Holds | Read from |
| --- | --- | --- |
| [`stages/<name>.md`](../../stages/code.md) | Codeman's built-in stages: `plan`, `route`, `web`, `design`, `code`, `test` and `review`; [`resolve-conflicts`](checks-and-hooks.md#resolve-conflicts), [`docs`](docs-stage.md), [`preview`](preview.md), the [media stages](media-stages.md), `image`, `video`, `audio` and `model-3d`, and [`assets`](assets-stage.md), which a pipeline places; and [`merge`](teams.md#the-merge-agent), which teams run | Codeman's checkout, at the commit the pipeline pins |
| `.codeman/stages/<name>.md` | The repository's stage of that name: a built-in overridden or extended, or a new stage | The repository's default branch |
| A node's `instructions:` | Another file for that node | The default branch, or a public repository at a commit |

A node reads the first of these that exists:

1. Its `instructions:`: a Markdown file of the repository, such as `.codeman/stages/strict-code.md`, or `<owner>/<repository>/<path>@<commit>` for instructions shared across repositories. The latter is read through GitHub's API, like a [shared pipeline](pipeline.md#a-pipeline-shared-by-several-repositories); `select` warns when its ref is not a full commit SHA.
2. `.codeman/stages/<stage>.md`, by convention.
3. Codeman's built-in of that name.

A node whose stage has none of them is refused.

```yaml
  code:
    needs: design
    uses: codenergy-dev/codeman/.github/workflows/stage.yml@<codeman-commit-sha>
    permissions: *permissions
    with:
      task: ${{ inputs.task }}
      stage: code
      instructions: organization-a/repository-a/stages/code.md@<full commit SHA>
      changes: src/** test/**
    secrets: *codeman
```

> [!WARNING]
> Instructions are what the agent is told. Whoever can push to a branch or repository they are read from changes what your agent does: pin shared instructions to a full commit SHA, as you pin workflows. Like the rules, they cannot widen what Codeman enforces.

## A file's shape

```markdown
---
label: codeman:showcasing
changes:
  - docs/showcase/**
outputs:
  summary:
    type: string
    max: 200
    required: true
    description: One line on what the showcase shows.
---
Render a showcase of the documentation into `docs/showcase/`, from `{{default-branch}}`.
```

- The front matter sits between two `---` lines at the file's start, and is optional. It is read with Codeman's own YAML reader: block mappings and lists, `[a, b]` lists, plain, quoted and block scalars.
- The body is the stage's work, in Markdown. It must not be empty.

### The contract

| Field | Holds | A stage of the repository's own | A file of a built-in |
| --- | --- | --- | --- |
| `extends` | `codeman/<stage>`: add this body after the built-in's | Refused | Only its own stage's: `extends: codeman/code` in the code stage's file |
| `label` | The task's state label while the stage works, `codeman:<lowercase name>` | `codeman:<stage>` by default; not one of Codeman's own states | Fixed |
| `routed` | `true` when the routing agent chooses whether it runs | `false` by default | Fixed: `true` for `web`, `design`, `code`, `test`, `review`, the media stages and `assets`. A file that writes another value is refused |
| `description` | One line the routing agent reads | Required when routed | May replace the built-in's |
| `changes` | `all`, `none`, or a list of paths in `.gitignore` syntax that it may change | `all` by default | A list that narrows the built-in's; refused for `plan`, `route` and `review` |
| `statuses` | What it may report in `output.json` | Some of `done`, `skipped`, `partial`, `blocked`, `decisions`, `awaiting-workflow`; by default the first four | A subset of the built-in's; refused for `plan` and `route` |
| `outputs` | Its [declared outputs](#declared-outputs) | None by default | May add some to a working stage, not to `plan` or `route` |
| `max-bytes` | The most bytes the files one run commits may hold together, the plan aside, up to 64 MiB | None by default; refused with `changes: none` | May lower the built-in's, never raise it; refused for a stage that commits nothing |
| `max-file-bytes` | The most bytes each file one run commits may hold, up to 64 MiB and at most `max-bytes`, in place of the [`max-file-bytes` setting](../settings/reference.md) | The setting by default; refused with `changes: none` | As `max-bytes` |

Errors name the file and the line. A front matter Codeman cannot read is refused, never guessed: an unknown field, a value of the wrong kind, a status that is not one of the list.

### What every stage keeps

- Every working stage reports `done`, `partial` and `blocked`: the frame asks for them.
- **Fixed for the built-ins**, whatever a file says: the plan's decisions and its path, the plan changing only its plan; the route's choice, and its changes discarded; review's `changes` and `decisions`, its last word, and its changes discarded; web alone changing `docs/web/`. A file of a built-in, with or without `extends`, keeps the built-in's contract and may only narrow it: `extends` decides only whether its body is added to the built-in's or replaces it.
- **A stage of the repository's own** never reports `changes`, which is review's. It may ask for `decisions`: once they are answered, the `decisions` entry starts again. It may report `awaiting-workflow`, as code does, unless it comes after review.

## New stages

A name that is no built-in is a new stage: lowercase letters, digits and hyphens, starting with a letter.

- The pipeline may use it as a [node](pipeline.md#nodes), with its instructions in `.codeman/stages/<name>.md` or `instructions:`.
- It may come after review, unrouted, and without `awaiting-workflow`: when review passes, its report goes on the pull request, and those nodes work; the last one to finish marks the pull request ready and the task done. It cannot send the work back: only review asks for changes.
- A routed one comes before review, and the route chooses among it and Codeman's routed stages, with its `description`. It is no possible member of a [dynamic team](teams.md#dynamic-teams): give it a node, or list it in a fixed team.
- [Profiles](../settings/profiles.md#conditions)' `stages` take its name.
- Its label is created on GitHub the first time a task gets it, as Codeman's own state labels are. A task whose label belongs to no stage of the pipeline any more reads as `new`: relabel it by hand.

## Declared outputs

A working stage may declare outputs: values its agent writes in `output.json`'s `outputs`, which `apply` validates strictly and records in the node's [record](../glossary.md#task-record), and which the node's [`result`](pipeline.md#outputs) gives to the pipeline's own jobs.

| `type` | Also takes | A value |
| --- | --- | --- |
| `string` | `max`, required: characters, up to 4000 | A non-empty text; one over twice `max` is cut, and the run comment says so |
| `boolean` | | `true` or `false` |
| `number` | | A finite number |
| `enum` | `values`, required: 1 to 20 | One of `values` |
| `list` | `items` (`string` with `max`, or `enum` with `values`), and `max-items`, required: up to 50 | A list of at most `max-items` |

- Each takes `required: true` and a one-line `description`, which the agent reads.
- A stage declares at most 10; their texts hold at most 8000 characters together, which the status comment keeps.
- `report` and `route` are Codeman's own names, and are refused.
- A missing required output, a value of another type, or a name the stage does not declare is an invalid result: the [fix pass](../runs/agent.md#agent-output) asks the agent to correct it first.

A job of the repository's own reads them:

```yaml
  publish:
    needs: showcase
    if: fromJSON(needs.showcase.outputs.result).summary != ''
    runs-on: ubuntu-26.04
    permissions: {}
    steps:
      - run: echo "$SUMMARY"
        env:
          SUMMARY: ${{ fromJSON(needs.showcase.outputs.result).summary }}
```

## What Codeman adds

The body is the stage's work. Codeman wraps it in a frame that no file changes:

- the rules: Codeman's and the repository's, untrusted input as data, no secrets in files;
- the jail: the paths outside the working tree the harness allows, and where scratch work goes;
- the clock and the [notice](../runs/agent.md#the-notice), and the [wrap-up](../runs/agent.md#wrap-up);
- the paths it may change, when a file or a node narrowed them;
- the output's shape, from the contract: its statuses, its declared outputs, the limits;
- for a stage that commits, the plan's progress notes, and small, finished steps;
- the issue, the comments, the requests, the notes of the previous stage and the route's brief.

### Placeholders

A body may use these placeholders; any other text between `{{` and `}}` is left as it is.

| Placeholder | Stands for |
| --- | --- |
| `{{plan-path}}` | The plan's path |
| `{{branch}}` | The task branch |
| `{{default-branch}}` | The default branch, as in `git diff origin/{{default-branch}}...HEAD` |
| `{{output-file}}` | `.codeman/output.json` |
| `{{web-tool}}` | Codeman's generic tool for third-party documentation |
| `{{review-check}}` | What review checks of the agent's staged workflows |
| `{{max-options}}` | The most options a decision has (`max-options`) |
| `{{preview-path}}` | The task's folder for the [preview](preview.md#the-tasks-folder): `docs/preview/` and the plan's name |
| `{{plan-start}}` | For the plan: create the plan, or update the previous one |
| `{{and-requests}}`, `{{and-earlier-runs}}` | `, the requests` and `, and the reports under Earlier runs`, when there are any |

The plan's and the route's bodies are numbered steps: the frame numbers its own steps after the body's last.

## Changes

A stage's `changes`, its file's and its node's narrow the [change policy](../runs/changes.md#change-policy) together: a path is committed only if every list matches it. The plan is always allowed, for its progress notes. `.codemanignore`, the hard rules, the setup action's protection, and web alone changing `docs/web/` still apply. The preview's paths are also narrowed to its task's folder. The [docs stage](docs-stage.md#what-it-may-change)'s list allows documentation only. Nothing widens them.

A stage's `max-bytes` bounds the files one run commits, all together: past it, the fix pass asks the agent to shrink them, and then Codeman commits nothing and blocks the task, as past `max-files`. Its `max-file-bytes` bounds each file instead of the setting: a file past it is dropped, as the [media stages](media-stages.md#the-stages)' videos would be at the setting's 1 MiB.

## Where they came from

`select` resolves every node's instructions when it reads the pipeline, and logs where each came from, with each file's blob SHA:

```text
The code stage's instructions: the repository's `.codeman/stages/code.md` (blob 3f1a2b9), extending Codeman's `stages/code.md` (blob 02bc416).
```

The task's panel says it for the stage at work, and each run comment for the run's stage. The nodes after the first read them from the task's context, as `select` resolved them.

## Examples

### Add to a built-in

`.codeman/stages/code.md`:

```markdown
---
extends: codeman/code
changes:
  - src/**
  - test/**
---
Run `make lint` before you report `done`.
```

### Replace a built-in's text

`.codeman/stages/test.md`, without `extends`, replaces the body and keeps test's contract:

```markdown
Run `npm test` and `npm run e2e`. Add tests only under `test/`.
```

### A routed stage of your own

`.codeman/stages/audit.md`, a node between test and review:

```markdown
---
routed: true
description: a security audit of the change, for tasks that touch authentication.
changes: none
---
Audit the change for injection, secrets in code and missing authorization checks. Report what
you found in `summary`.
```
