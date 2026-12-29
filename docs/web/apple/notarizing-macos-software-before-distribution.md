---
title: "Notarizing macOS software before distribution"
url: https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution
created_at: 2026-12-29T13:46:40-03:00
updated_at: 2026-12-29T13:46:40-03:00
tool: docs/web/tools/apple-developer.md
---

# Notarizing macOS software before distribution

Apple's page, in Codeman's words: only what distributing a Mac app outside the App Store relies on.

- **What it is** ("Overview"): Apple's notary service scans software signed with a Developer ID, and returns a ticket. It is automated, and it is not App Review. The ticket can be stapled to the software, and Apple also publishes it online for Gatekeeper.
- **When it is required** ("Overview"): since macOS 10.15, for all software built after June 1, 2019 and distributed with a Developer ID. Software distributed through the Mac App Store does not need it.
- **What can be notarized** ("Overview"): apps, other bundles, disk images (UDIF) and flat installer packages.
- **What the service requires** ("Prepare your software for notarization"):
  - every executable distributed has a valid code signature, made with a Developer ID certificate and a secure timestamp;
  - the Hardened Runtime is enabled for apps and command line tools;
  - no executable has the `com.apple.security.get-task-allow` entitlement set to true;
  - the software links against the macOS 10.9 SDK or later.
- **Tools** ("Overview"): `notarytool`, or Xcode 14 or later. The service has not accepted uploads from `altool` since November 1, 2023.
- **A leaked signing key** ("Overview"): the service keeps an audit trail of what was signed with the key, and Apple can revoke the tickets of unauthorized versions.
