---
title: "node: doc/api/crypto.md at 955266b"
url: https://github.com/nodejs/node/blob/955266bfdd854cd280dffd47548673914484e4c0/doc/api/crypto.md
created_at: 2026-12-29T13:46:40-03:00
updated_at: 2026-12-29T13:46:40-03:00
tool: docs/web/tools/github-repositories.md
---

# node: doc/api/crypto.md at 955266b

Node.js's crypto API docs at the commit of the tag `v24.21.0`, in Codeman's words: the file is about 240 KB. Only `crypto.argon2` is recorded.

- **`crypto.argon2(algorithm, parameters, callback)`**, added in v24.7.0: derives a key from a password with `"argon2d"`, `"argon2i"` or `"argon2id"`. It is built into Node.js, so it needs no package. An earlier version of Node.js 24 does not have it.
- **Required parameters**: `message` (the password), `nonce` (the salt, at least 8 bytes; random and at least 16 bytes is recommended), `parallelism`, `tagLength`, `memory` (in blocks of 1 KiB) and `passes`.
- **Optional parameters**: `secret`, a pepper kept apart from the derived key, and `associatedData`.
