---
title: "node: doc/api/net.md at ce7aaf1"
url: https://github.com/nodejs/node/blob/ce7aaf1cee78b8cf0ce17364260535c418d3ed26/doc/api/net.md
created_at: 2026-12-29T14:26:08-03:00
updated_at: 2026-12-29T14:26:08-03:00
tool: docs/web/tools/github-repositories.md
---

# node: doc/api/net.md at ce7aaf1

Node.js's `net` docs at the commit of the tag `v24.22.1`, in Codeman's words: the file is over 30 KB. Only Unix sockets are recorded.

- **Length.** A socket's path is limited by the system: typically 107 bytes on Linux and 103 on macOS. A longer one throws ("Identifying paths for IPC connections").
- **Life.** `server.close()` removes the socket that `net.createServer()` made. After a crash, the socket stays in the file system until something removes it ("Identifying paths for IPC connections").
- **Permissions.** `server.listen()` takes `readableAll` and `writableAll`, both `false` by default, which open the socket to every user ("`server.listen(options[, callback])`").
