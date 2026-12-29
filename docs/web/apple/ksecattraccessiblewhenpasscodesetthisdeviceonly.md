---
title: "kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly"
url: https://developer.apple.com/documentation/security/ksecattraccessiblewhenpasscodesetthisdeviceonly
created_at: 2026-12-29T14:26:39-03:00
updated_at: 2026-12-29T14:26:39-03:00
tool: docs/web/tools/apple-developer.md
---

# kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly

Apple's page, in Codeman's words.

- The keychain item can be read only while the device is unlocked, and only exists on a device with a passcode.
- It never moves to another device: a backup restored elsewhere does not have it.
- Turning the passcode off deletes it.
