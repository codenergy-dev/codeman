---
title: git: Documentation/git-config.adoc at 566b699
url: https://github.com/git/git/blob/566b6997dd4710b625c0882cf10a7443bf52d183/Documentation/git-config.adoc
created_at: 2026-12-02T09:12:13-03:00
updated_at: 2026-12-02T09:12:13-03:00
tool: docs/web/tools/github-repositories.md
---

# git: Documentation/git-config.adoc at 566b699

git's manual page of `git config`, under git's license (GPL-2.0, `COPYING`): recorded in our own words, only what Codeman relies on.

- **`GIT_CONFIG_GLOBAL` and `GIT_CONFIG_SYSTEM`** make git take the global or system configuration from the given files instead (ENVIRONMENT). `/dev/null` gives an empty one.
- **`GIT_CONFIG_NOSYSTEM`** makes git skip the system-wide `$(prefix)/etc/gitconfig` (ENVIRONMENT).
- The repository's own configuration is `$GIT_DIR/config` (FILES): in a job, the one `actions/checkout` writes, never a file of the repository's content.
