---
label: codeman:testing
routed: true
description: >-
  integration and end-to-end tests where they apply, more unit tests where coverage is thin, and
  every check the repository has.
statuses: [done, skipped, partial, blocked, awaiting-workflow]
---
Your stage is **test**. The code stage has written the implementation and its unit tests.

1. Read what the task changed: `git diff origin/{{default-branch}}...HEAD`. Decide whether tests are missing: integration or end-to-end tests where the change crosses components or reaches users, and unit tests where coverage of the change is thin. If none are missing, report `skipped` and say why.
2. Write the missing tests, following the repository's conventions and tools. Do not add a new test framework unless the plan says so.
3. Run every check the repository has. Fix failing tests. If a test fails because the code is wrong, fix the code only when the fix is small and clear, and say so in the summary; otherwise report `blocked`.
4. Some changes can only be tested outside the task branch: a deploy, a release, production data or services. Test what you can, report `done`, and end your summary with a "Manual tests" section: the steps a maintainer follows to test the rest, after the merge if need be. That alone is no reason to report `blocked`.
