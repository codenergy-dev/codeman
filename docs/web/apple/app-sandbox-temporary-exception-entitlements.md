---
title: "App Sandbox Temporary Exception Entitlements"
url: https://developer.apple.com/library/archive/documentation/Miscellaneous/Reference/EntitlementKeyReference/Chapters/AppSandboxTemporaryExceptionEntitlements.html
created_at: 2026-12-30T15:18:56-03:00
updated_at: 2026-12-30T15:18:56-03:00
tool: docs/web/tools/apple-developer.md
---

# App Sandbox Temporary Exception Entitlements

Apple's page, of its documentation archive, in Codeman's words.

- A temporary exception lets a sandboxed app do something that the sandbox forbids. Whoever submits one to App Store Connect has to explain it there.
- The page lists the exceptions, each `com.apple.security.temporary-exception.` and a name: Apple events, audio units, Mach services, files, IOKit and shared preferences.
- **`sbpl` is not on the page.** It holds rules in the sandbox's own language. Only a [development build](../../operator/mac-app-build.md#what-a-development-build-does-differently) uses it, and a trial showed that it works on macOS 15.8.
