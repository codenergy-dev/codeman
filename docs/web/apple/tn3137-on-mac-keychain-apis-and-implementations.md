---
title: "TN3137: On Mac keychain APIs and implementations"
url: https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains
created_at: 2026-12-29T14:26:39-03:00
updated_at: 2026-12-29T14:26:39-03:00
tool: docs/web/tools/apple-developer.md
---

# TN3137: On Mac keychain APIs and implementations

Apple's technical note, in Codeman's words: only what choosing a keychain relies on.

- macOS has two keychains. The file-based one is on its way to deprecation, and the data protection one is Apple's recommended default ("Overview", "Choosing the right keychain").
- The `SecItem` API uses the file-based keychain unless `kSecUseDataProtectionKeychain`, or `kSecAttrSynchronizable`, is true ("Overview").
- Protecting an item with Touch ID, or a key with the Secure Enclave, needs the data protection keychain ("Implementation differences").
- That keychain gives a program the items of its access groups, which come from its code signing entitlements. A provisioning profile must authorize them, and the program needs an app's bundle structure to carry it ("Implementation differences").
- It works only in the context of a user who is logged in, not in a daemon ("Implementation differences").
