---
title: "NO_COLOR: disabling ANSI color output by default"
url: https://no-color.org/
created_at: 2026-12-29T20:18:13-03:00
updated_at: 2026-12-29T20:18:13-03:00
tool: docs/web/tools/fetch-markdown.md
---

# NO_COLOR: disabling ANSI color output by default

An informal standard for command-line programs, in Codeman's words: the page has no license.

- **The variable.** When `NO_COLOR` is present and not an empty string, whatever its value, a program adds no ANSI color to its output (the opening section).
- **What wins over it.** A user's configuration file or a command-line argument for one run may turn color on again (Frequently Asked Questions).
