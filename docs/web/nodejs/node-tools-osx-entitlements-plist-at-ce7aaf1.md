---
title: "node: tools/osx-entitlements.plist at ce7aaf1"
url: https://github.com/nodejs/node/blob/ce7aaf1cee78b8cf0ce17364260535c418d3ed26/tools/osx-entitlements.plist
created_at: 2026-12-29T14:26:08-03:00
updated_at: 2026-12-29T14:26:08-03:00
tool: docs/web/tools/github-repositories.md
license: MIT
---

# node: tools/osx-entitlements.plist at ce7aaf1

The entitlements the official macOS binary of Node.js is signed with.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>com.apple.security.cs.allow-jit</key>
    <true/>
    <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
    <true/>
    <key>com.apple.security.cs.disable-executable-page-protection</key>
    <true/>
    <key>com.apple.security.cs.allow-dyld-environment-variables</key>
    <true/>
    <key>com.apple.security.cs.disable-library-validation</key>
    <true/>
    <key>com.apple.security.get-task-allow</key>
    <true/>
</dict>
</plist>
```
