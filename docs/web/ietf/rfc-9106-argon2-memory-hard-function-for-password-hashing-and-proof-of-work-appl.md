---
title: "RFC 9106: Argon2 Memory-Hard Function for Password Hashing and Proof-of-Work Applications"
url: https://www.rfc-editor.org/rfc/rfc9106.html
created_at: 2026-12-29T14:26:39-03:00
updated_at: 2026-12-29T14:26:39-03:00
tool: docs/web/tools/fetch-markdown.md
---

# RFC 9106: Argon2 Memory-Hard Function for Password Hashing and Proof-of-Work Applications

The RFC, in Codeman's words: only how to choose Argon2's parameters.

- **Two options that suit any environment** (section 4, "Parameter Choice", and 7.4, "Recommendations"), both Argon2id with 4 lanes, a 128-bit salt and a 256-bit tag:
  - the first: 1 pass over 2 GiB;
  - the second, where memory is short: 3 passes over 64 MiB.
- **Otherwise** (section 4, steps 3 to 11): choose Argon2id when unsure, take 4 lanes, take the most memory each call can afford, then as many passes as the affordable time allows.
- **Its example for disk encryption** (section 4): 3 seconds on 2 cores of 2 GHz, with 4 lanes and 6 GiB.
- **For a fixed time** (section 7.3): with Argon2id, one pass over more memory costs an attacker the most.
