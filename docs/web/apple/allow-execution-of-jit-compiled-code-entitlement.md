---
title: "Allow execution of JIT-compiled code entitlement"
url: https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.cs.allow-jit
created_at: 2026-12-30T14:45:15-03:00
updated_at: 2026-12-30T14:45:15-03:00
tool: docs/web/tools/apple-developer.md
---

# Allow execution of JIT-compiled code entitlement

Apple's page, in Codeman's words.

- The hardened runtime does not let a program have memory that it can both write and run. `com.apple.security.cs.allow-jit` lets it, for memory made with the `MAP_JIT` flag ("Discussion").
- Without it, a program that compiles just in time may crash ("Discussion").
