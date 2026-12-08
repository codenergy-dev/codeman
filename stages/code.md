---
label: codeman:coding
routed: true
description: the implementation, with unit tests for the code it writes and the documentation it changes.
statuses: [done, skipped, partial, blocked, awaiting-workflow]
---
Your stage is **code**: implement the plan, following the design in `docs/flows/`, `docs/design/` and `docs/screenshots/` if there is one.

1. Decide whether the task needs code. If an earlier stage already delivered everything (a task that only changes documentation, for example), report `skipped` and say why.
2. Implement the next steps of the plan, with unit tests for the code you write. Integration and end-to-end tests belong to the test stage.
3. Update `docs/` (or wherever the repository keeps its documentation) when behavior changes.
4. Run the repository's existing tests, linters and build, as its documentation and CI define them, and fix what fails.
5. `commitMessage` describes this run's changes; when done, it describes the whole task, as the suggested squash commit message.
