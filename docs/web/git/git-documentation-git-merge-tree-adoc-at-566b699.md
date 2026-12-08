---
title: git: Documentation/git-merge-tree.adoc at 566b699
url: https://github.com/git/git/blob/566b6997dd4710b625c0882cf10a7443bf52d183/Documentation/git-merge-tree.adoc
created_at: 2026-12-02T09:12:13-03:00
updated_at: 2026-12-02T09:12:13-03:00
tool: docs/web/tools/github-repositories.md
---

# git: Documentation/git-merge-tree.adoc at 566b699

git's manual page of `git merge-tree`, under git's license (GPL-2.0, `COPYING`): recorded in our own words, only what Codeman relies on.

- **No working tree, no index.** In its `--write-tree` mode, `git merge-tree <branch1> <branch2>` "performs a merge, but does not make any new commits and does not read from or write to either the working tree or index" (DESCRIPTION). It uses the same merge machinery as `git merge`: three-way content merges, rename detection, recursive merge bases (DESCRIPTION).
- **Output.** A clean merge prints one line, the OID of the merged top-level tree; a conflicted one prints that line, then the conflicted file info, then informational messages (OUTPUT).
- **`--name-only`.** The conflicted file info lists each conflicted file's name once, instead of mode, OID and stage tuples (OPTIONS).
- **`-z`.** File names are not quoted, and each ends with a NUL; the messages section starts with a NUL (OPTIONS).
- **Exit status.** 0 for a clean merge, 1 for a merge with conflicts, anything else when the merge could not start or complete, with unspecified output (EXIT STATUS).
- **Unrelated histories.** Without `--allow-unrelated-histories`, it errors out when the two branches share no history (OPTIONS).
