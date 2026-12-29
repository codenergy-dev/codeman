---
title: "Password Storage Cheat Sheet"
url: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
created_at: 2026-12-29T14:26:39-03:00
updated_at: 2026-12-29T14:26:39-03:00
tool: docs/web/tools/fetch-markdown.md
---

# Password Storage Cheat Sheet

OWASP's page, in Codeman's words. Read from its Markdown source, `cheatsheets/Password_Storage_Cheat_Sheet.md` in `OWASP/CheatSheetSeries`.

- **Argon2id comes first**, with at least 19 MiB of memory, 2 passes and 1 lane ("Introduction").
- **Its minimum configurations** are equal in defense, and trade memory for passes: 46 MiB with 1 pass, 19 MiB with 2, 12 MiB with 3, 9 MiB with 4 and 7 MiB with 5, each with 1 lane ("Argon2id").
- **They are minimums for a server** that checks many logins. The page says to measure on the target system and to make guessing expensive while signing in stays practical ("Argon2id").
