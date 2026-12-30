---
title: "App Groups Entitlement"
url: https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.application-groups
created_at: 2026-12-30T12:30:28-03:00
updated_at: 2026-12-30T12:30:28-03:00
tool: docs/web/tools/apple-developer.md
---

# App Groups Entitlement

Apple's page, in Codeman's words: only what sharing a container and a socket relies on.

- `com.apple.security.application-groups` lists the groups of an app. The apps of a group come from one team, and share a container ("Discussion").
- On macOS, a group may be named `<team identifier>.<group name>`, which needs no registration with Apple ("Discussion").
- The apps of a group can talk through a Unix socket in the group's container, also when one of them is sandboxed and the other is not. The system limits the length of the socket's name ("Discussion").
- A group registered in the developer's account is also an access group of the keychain ("Discussion").
