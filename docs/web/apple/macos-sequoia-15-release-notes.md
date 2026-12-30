---
title: "macOS Sequoia 15 Release Notes"
url: https://developer.apple.com/documentation/macos-release-notes/macos-15-release-notes
created_at: 2026-12-30T14:45:15-03:00
updated_at: 2026-12-30T14:45:15-03:00
tool: docs/web/tools/apple-developer.md
---

# macOS Sequoia 15 Release Notes

Apple's page, in Codeman's words: only what "System Integrity Protection" says of app groups.

- The containers of app groups are protected, as those of apps are since macOS 14 ("New Features").
- An app of the group reaches its container without a question when it gets the path from the system's method, and one of these is true: it comes from the Mac App Store, the group's name starts with its team's identifier, or a provisioning profile in the app allows the group ("New Features").
- For another app, the system may ask the person. The answer counts until that app ends ("New Features").
- An app that comes through TestFlight may be asked, by mistake, about the container of its own group ("Known Issues").
