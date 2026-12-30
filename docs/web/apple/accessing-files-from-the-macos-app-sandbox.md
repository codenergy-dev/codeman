---
title: "Accessing files from the macOS App Sandbox"
url: https://developer.apple.com/documentation/security/accessing-files-from-the-macos-app-sandbox
created_at: 2026-12-30T12:30:28-03:00
updated_at: 2026-12-30T12:30:28-03:00
tool: docs/web/tools/apple-developer.md
---

# Accessing files from the macOS App Sandbox

Apple's page, in Codeman's words: only what keeping the vault in a container relies on.

- **The app's container** ("Use files in your app's container"): macOS makes it in `~/Library/Containers` when a sandboxed app first opens. The app reads and writes it freely, and may run programs in it.
- **Other programs** (same section): since macOS 14, the system asks the person before an app reads another app's container. It also asks for an app without the sandbox. If the person agrees, that app can reach any container until it exits.
- **Two signatures of one app** (same section): a version from the Mac App Store and one built locally may count as different apps, so the system may ask when the second reaches the container.
- **Files outside** ("Access files with standard user interactions"): the app reaches a file or a folder that the person chooses in an open or save panel. It cannot run programs from there.
- **The container of an app group** ("Share files between related apps with app group containers"): an app reaches it without a question if it has the group's entitlement, finds the container through the system's method, and comes from the Mac App Store or is notarized. A notarized app also needs the group in its provisioning profile, or a group whose name starts with the team's identifier.
