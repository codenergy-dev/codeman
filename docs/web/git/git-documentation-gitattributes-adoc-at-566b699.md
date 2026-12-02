---
title: git: Documentation/gitattributes.adoc at 566b699
url: https://github.com/git/git/blob/566b6997dd4710b625c0882cf10a7443bf52d183/Documentation/gitattributes.adoc
created_at: 2026-12-02T09:12:13-03:00
updated_at: 2026-12-02T09:12:13-03:00
tool: docs/web/tools/github-repositories.md
---

# git: Documentation/gitattributes.adoc at 566b699

git's manual page of attributes, under git's license (GPL-2.0, `COPYING`): recorded in our own words, only what Codeman relies on.

- **Filters live in the configuration.** The `filter` attribute only names "a filter driver specified in the configuration"; the driver's `clean`, `smudge` or `process` commands are `filter.<driver>.*` configuration variables (`filter`). A `.gitattributes` file cannot define the command.
- **Built-in merge drivers run no program.** `text` (three-way merge with conflict markers `<<<<<<<`, `=======` and `>>>>>>>`), `binary` (keeps the branch's version and leaves the path conflicted) and `union` (takes lines from both sides, without markers) (Built-in merge drivers).
- **Custom merge drivers live in the configuration.** "The definition of a merge driver is done in the `.git/config` file, not in the `gitattributes` file"; `merge.<driver>.driver` holds its command (Defining a custom merge driver).
