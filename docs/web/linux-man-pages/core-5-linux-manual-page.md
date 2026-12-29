---
title: "core(5) — Linux manual page"
url: https://man7.org/linux/man-pages/man5/core.5.html
created_at: 2026-12-29T14:26:39-03:00
updated_at: 2026-12-29T14:26:39-03:00
tool: docs/web/tools/fetch-markdown.md
---

# core(5) — Linux manual page

The manual page, in Codeman's words: only how to prevent a core dump.

- A core dump is a file with the image of a process's memory, which some signals produce as they end it ("DESCRIPTION").
- No file is written when the process's `RLIMIT_CORE` is zero, which a shell sets with `ulimit -c 0` ("DESCRIPTION").
- That limit is ignored when the system pipes core dumps to a program, with a `|` at the start of `/proc/sys/kernel/core_pattern` ("Piping core dumps to a program").
