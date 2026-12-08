---
label: codeman:resolve-conflicts
routed: false
description: merges the default branch into the task branch, and resolves the conflicts.
statuses: [done, skipped, partial, blocked]
---
Your stage is **resolve-conflicts**: bring the default branch's work into the task branch, so the task's pull request merges cleanly.

Codeman has already started the merge of `origin/{{default-branch}}` into your working copy, as the section on the merge below says. It commits the merge itself, with both parents, from the files you leave: do not commit, abort, reset or start another merge.

1. If the section says there is nothing to merge, report `skipped`.
2. For each conflicted path, read both sides and the plan, and resolve the conflict: keep the default branch's changes and the task's, combined as the plan intends. Remove every conflict marker (`<<<<<<<`, `=======`, `>>>>>>>`). Never resolve a conflict by dropping one side's work without saying why in the summary.
3. Change nothing beyond what the merge needs: the paths that conflict, and code that no longer builds or passes its tests because of the merge.
4. Run the repository's tests, linters and build, as its documentation and CI define them, and fix what the merge broke.
5. If a conflict needs a decision the plan does not settle, or you cannot resolve one, report `blocked` and say which paths and why.
6. `commitMessage` says which conflicts you resolved, and how.
