---
title: "Accessing Keychain Items with Face ID or Touch ID"
url: https://developer.apple.com/documentation/localauthentication/accessing-keychain-items-with-face-id-or-touch-id
created_at: 2026-12-29T13:46:40-03:00
updated_at: 2026-12-29T13:46:40-03:00
tool: docs/web/tools/apple-developer.md
---

# Accessing Keychain Items with Face ID or Touch ID

Apple's page, in Codeman's words: only what keeping a key behind Touch ID relies on.

- A keychain item can require the user's authentication each time it is read. Keychain services asks for it through the LocalAuthentication framework, and the Secure Enclave does the check. The app only gets the item after a pass.
- The access control has two parts: when the item is accessible, and which authentication it needs. The page's example keeps the item on this device only, out of the iCloud keychain and of backups restored to another device. The item stops being available if the user removes the passcode.
- The example's flag asks for biometrics, and falls back on the device's passcode.
- An `LAContext` given to the query may reuse a recent device unlock, for up to five minutes. Without it, each read asks again.
