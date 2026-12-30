---
title: "Accessing app group containers in your existing macOS app"
url: https://developer.apple.com/documentation/xcode/accessing-app-group-containers
created_at: 2026-12-30T14:45:15-03:00
updated_at: 2026-12-30T14:45:15-03:00
tool: docs/web/tools/apple-developer.md
---

# Accessing app group containers in your existing macOS app

Apple's page, in Codeman's words: only what the socket's container relies on.

- Since macOS 15, the system protects the containers of app groups. When an app outside the group tries to reach one, or an app's own container, the system asks the person ("Overview").
- Only programs signed by one team can be in a group: its apps and the processes that support them ("Add app group membership to your app").
- A group named `<team identifier>.<group name>` needs neither a provisioning profile nor registration. The system checks that the prefix is the team that signed the program ("Use app groups that you don't provision").
- Such a group cannot be used as an access group of the keychain ("Use app groups that you don't provision").
- A group that starts with `group.` has to be in the provisioning profile ("Use provisioned app groups").
