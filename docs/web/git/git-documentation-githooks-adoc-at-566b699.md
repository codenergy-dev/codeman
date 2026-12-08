---
title: git: Documentation/githooks.adoc at 566b699
url: https://github.com/git/git/blob/566b6997dd4710b625c0882cf10a7443bf52d183/Documentation/githooks.adoc
created_at: 2026-12-02T09:12:13-03:00
updated_at: 2026-12-02T09:12:13-03:00
tool: docs/web/tools/github-repositories.md
---

# git: Documentation/githooks.adoc at 566b699

git's manual page of hooks, under git's license (GPL-2.0, `COPYING`): recorded in our own words, only what Codeman relies on.

- **Where hooks are.** In `$GIT_DIR/hooks/`, or in the directory the `core.hooksPath` configuration variable names (SYNOPSIS, DESCRIPTION). `-c core.hooksPath=/dev/null` leaves none to run.
- **`pre-merge-commit`** is invoked by `git merge` after a successful merge, before the commit message is obtained; `--no-verify` bypasses it (pre-merge-commit).
- **`post-merge`** is invoked by `git merge`, and not when the merge failed due to conflicts (post-merge).
