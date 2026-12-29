---
title: "Resolving common notarization issues"
url: https://developer.apple.com/documentation/security/resolving-common-notarization-issues
created_at: 2026-12-29T14:26:39-03:00
updated_at: 2026-12-29T14:26:39-03:00
tool: docs/web/tools/apple-developer.md
---

# Resolving common notarization issues

Apple's page, in Codeman's words: only the entitlement for debugging.

- `com.apple.security.get-task-allow` makes a program easy to debug by getting around some of the system's checks. In a shipped app, it can let an attacker inject code as it runs ("Avoid the get-task-allow entitlement").
- Notarization refuses an executable that has it ("Avoid the get-task-allow entitlement").
- Library validation keeps a program from loading untrusted code. Only a program that hosts plug-ins should turn it off ("Avoid the get-task-allow entitlement").
