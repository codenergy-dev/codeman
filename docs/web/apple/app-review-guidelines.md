---
title: "App Review Guidelines"
url: https://developer.apple.com/app-store/review/guidelines/
created_at: 2026-12-30T12:30:28-03:00
updated_at: 2026-12-30T12:30:28-03:00
tool: docs/web/tools/apple-developer.md
---

# App Review Guidelines

Apple's page, in Codeman's words: only the rules that a Mac app for operating Codeman has to meet. The page said that it was last updated on October 16, 2026.

- **2.1(a), complete apps.** What is submitted is final. An app with a sign-in comes with a demonstration account, or with a demonstration mode that Apple approved before.
- **2.2, betas.** They go to TestFlight, not to the store. They have to meet the same rules, and a significant update goes through TestFlight's own review before testers get it.
- **2.4.5, the Mac App Store.**
  - (i) The app is sandboxed.
  - (ii) It is one bundle that contains all it needs, and installs nothing in shared places.
  - (iii) Without consent, nothing of it starts at login, or keeps running after the person quits it.
  - (iv) It does not download or install apps, code or resources that add features or change it significantly from what was reviewed.
  - (v) It does not ask for root.
  - (vii) It is updated only by the store.
  - (ix) All its languages are in the one bundle.
- **2.5.2, code.** The app stays inside its container. It does not download, install or run code that brings or changes its features. The exception, for apps that teach programming, does not fit Codeman.
