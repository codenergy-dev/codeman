---
status: in progress
created_at: 2026-11-27T16:25:00-03:00
updated_at: 2026-11-27T19:10:00-03:00
commit: 7cffbde
---

# Tell the agent which changes will be dropped

## Goal

The agent learns, while its session is still live, which of its changes Codeman will drop, and can move, undo or report them. Its summary and docs then never claim a file that will not be committed. The prompt no longer promises to stage workflows when the repository's rules protect them.

## Context

- **The change policy.** `apply` drops changes to protected paths, under `.codeman/`, over `max-file-bytes`, and so on, with a reason each (`checkChanges` in `src/policy.ts`). It lists them in the run comment for the maintainers ([change policy](../runs/changes.md#change-policy)). The agent never learns of them: the drop happens after its run.
- **The fix pass.** When the harness exits with time left, the agent job checks the output as `apply` will, and resumes the session once with its problems ([the fix pass](../runs/agent.md#the-fix-pass)). It checks only `output.json`.
- **Workflows.** The prompt says, whatever the rules: "Workflow files you write under `.github/workflows/` are not committed there: Codeman stages them under `.codeman/workflows/` until a maintainer reads and accepts them" (`agentRules` in `src/platform/github/conventions.ts`).
  - The default rules protect all of `.github/`. A repository must re-allow `.github/workflows/` to get staging ([protected paths](../runs/changes.md#protected-paths)).
  - So by default a workflow is dropped, not staged, while the prompt says it is staged. The prompt lists the protected paths too, so the agent gets both.

### What the live test showed (2026-11-26)

The repository had no `.codemanignore`, so the default rules applied.

1. Its test stage, at about 100 tokens per second, wrote `.github/workflows/tools-ci.yml`, for live tests the plan's answered decision asked for.
2. It documented the workflow in `docs/tools/README.md` as present, and reported it in its summary.
3. `apply` dropped the file as protected. The agent's log listed it as "added", and nothing told the agent.
4. The next stage, review, searched for the file, found nothing, and asked for changes: "the CI workflow is missing" and "the docs describe a workflow that does not exist".

The task lost a review round. It was left with US$ 0.07 of its US$ 5.00 budget, short of another code and review.

## Decisions

The responsible person approved every recommendation below on 2026-11-27.

1. **When the agent is told.**
   - (a) In the fix pass. Before the session ends, the agent job lists the working tree's changes as the agent, checks them with `checkChanges`, and adds every change that would be dropped to the fix prompt, with its reason. It does so in the same single resume as the output's problems.
   - (b) Only in the next run's prompt, from the task's record.

   **Recommendation: (a).** The agent can still act in the same session, with its context. Option (b) comes a run late. **Answer (2026-11-27): as recommended.**
2. **What the agent is asked to do with a dropped change.** Recommendation: for each one, move the work to an allowed path if it belongs to the task; otherwise undo it. Either way, correct the summary and any doc that mentions it. When neither works, as for a workflow under protected rules, report the need in the output.
3. **The workflow sentence when `.github/workflows/` is protected.**
   - (a) The prompt states only what holds. With staging, it says what it says today. Without staging, it says that workflow files are dropped, and that a workflow the task needs goes, as a fenced YAML block, in the plan's progress section and in `reason`, for a maintainer to add.
   - (b) Change the default rules to allow staging under `.github/workflows/`. Staged workflows do not run, and a maintainer accepts them. But it is a security setting that every repository with default rules would get at once.
   - (c) As today.

   **Recommendation: (a).** Option (b) could be offered later as a repository's choice, in the `.codemanignore` that Codeman proposes. **Answer (2026-11-27): as recommended.**
4. **Time.** The fix pass runs only with two minutes left today. Options: (a) the same rule; (b) a longer minimum when changes would be dropped. **Recommendation: (a).** **Answer (2026-11-27): as recommended.**

## Steps

1. **List the changes before the seal.** A function that lists the working tree's changes as the agent, as `collectChanges` does after the seal, with tests in `src/collect.test.ts`. Done when it passes, including for deleted files and links.
   - **Done on 2026-11-27,** in `e5c9d61`. The agent cannot read the checkout's `.git`, in the runner's home, and its configuration may hold the job's credentials. So root writes a baseline under `/opt/codeman/` before the run, readable by the agent's group alone: the checkout's index and `info/exclude`, an unborn `HEAD`, no configuration, objects or hooks. `listChangesAsAgent` runs `git status` against it and `find` for kinds and sizes, as the agent, outside the jail, with an empty environment and no configuration but the command line's, so nothing of the agent's runs. The listing test needs GNU find: it skips on macOS, and passed in a Linux container. A spot check there, with `sudo`, a closed runner home and an agent `~/.gitconfig` with a monitor and a filter, listed the changes and ran neither.
2. **The fix pass.** Following decisions 1, 2 and 4: `src/steps/agent.ts` checks the changes with the task's rules and adds the dropped ones to `fixPrompt` in `src/prompt.ts`, with their reasons. The job's log lists them. Tests in `src/prompt.test.ts` and the steps' tests. Done when they pass.
   - **Done on 2026-11-27,** in `COMMIT2`. The agent step had no tests: `src/steps/agent.test.ts` tests `checksChanges` (web, design, code and test) and `droppedChanges`, which uses apply's rules through a new `stagePolicy`, shared with `apply`. Also told: a run over `max-files`, which `checkChanges` reports as an error with no list. The prompt lists at most 50 dropped changes. Every fix prompt now starts with `FIX_OPENING`, which the e2e fake model reads instead of the output's sentence, since a fix pass may be for dropped changes alone. A failure to write the baseline, list or check the changes is a warning, and the fix pass checks the output alone. The scenarios whose code stage leaves changes that are dropped get a `fix: []` round: `security/workflow-staged`, `security/workflow-accept-backdated` and `failures/clones-inside-tree`; the first and the last assert that the fix pass ran.
3. **Workflow rules.** Following decision 3: `agentRules` in the GitHub conventions takes whether the rules protect the workflows' directory, through `ignoredPaths` with the directory's probes. Tests in `src/prompt.test.ts`. Done when they pass for the default rules and for rules that re-allow workflows.
   - **Done on 2026-11-27,** in `COMMIT2`. `stagePrompt` probes a new file, `.github/workflows/example.yml`, rather than the directory's `probes`, which are Codeman's own workflows: a repository may re-allow workflows and still protect those. Decision 3 (a) puts the YAML block in `reason`, which `apply` reads only for some statuses, `blocked` among them, with the summary's size target. So the block goes in the plan's progress notes, and the agent says so in `summary`, and in `reason` when it reports `blocked`. Without staging, the agent is also told never to report `awaiting-workflow`.
4. **Docs.** `docs/runs/agent.md` (the fix pass) and `docs/runs/changes.md` (change policy, on-demand workflows). Done when `npm run check` passes.
   - **Done on 2026-11-27,** in `COMMIT2`. Also `docs/development/e2e/fakes.md` and `docs/development/e2e/scenarios.md`, for the fix prompt's opening and `fix: []`. `npm run check` passes but for the known `src/gateway/bootstrap.test.ts` failure on macOS, whose PATH lacks bash; the build ran on its own.
5. **Check on a real run.** The responsible person runs a task whose plan asks for a workflow, in a repository with the default rules. Done when the agent's log shows the fix pass naming the dropped workflow, and the output names the need without claiming the file.
   - **Left to the responsible person.** Before it, the E2E workflow's simulator scenarios `security/workflow-staged`, `security/workflow-accept-backdated`, `failures/clones-inside-tree` and `failures/invalid-output-fix-pass` cover the change.

## Out of scope

- Changing the default rules: decision 3 (b).
- Dropped changes that a maintainer re-allows later.
- A second fix pass: the agent gets one resume, for its output and its changes together.
