---
title: "Embedding a command-line tool in a sandboxed app"
url: https://developer.apple.com/documentation/xcode/embedding-a-helper-tool-in-a-sandboxed-app
created_at: 2026-12-30T12:30:28-03:00
updated_at: 2026-12-30T12:30:28-03:00
tool: docs/web/tools/apple-developer.md
---

# Embedding a command-line tool in a sandboxed app

Apple's page, in Codeman's words: only what shipping Node.js inside the app relies on.

- A sandboxed app can carry a tool built outside Xcode and start it as a process of its own ("Overview").
- The tool goes in the app's `Contents/MacOS` ("Embed the helper tool").
- It is signed with two entitlements only, `com.apple.security.app-sandbox` and `com.apple.security.inherit`. Others can make it crash when the app starts it ("Build and validate").
- `com.apple.security.get-task-allow` does not go together with `inherit` ("Create the helper tool target").
- `lipo` joins the tool's builds for Intel and Apple silicon in one file ("Build the tool").
- The hardened runtime is not required in the Mac App Store, and is still advised ("Create the app project").
