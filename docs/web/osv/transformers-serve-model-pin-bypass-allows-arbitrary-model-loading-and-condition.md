---
title: "Transformers: serve model-pin bypass allows arbitrary model loading and conditional code execution"
url: https://osv.dev/vulnerability/GHSA-p9cj-vqc4-6qf6
created_at: 2026-12-24T16:12:02-03:00
updated_at: 2026-12-24T16:12:02-03:00
tool: docs/web/tools/osv-dev.md
---

# Transformers: serve model-pin bypass allows arbitrary model loading and conditional code execution

What Codeman relies on, in its own words, from `https://api.osv.dev/v1/vulns/GHSA-p9cj-vqc4-6qf6`, published 2026-12-06 and modified 2026-12-22 by GitHub's database (reviewed 2026-12-22).

- **Aliases** (`aliases`): CVE-2026-145808. **Severity** (`database_specific.severity`): HIGH. **Weakness** (`database_specific.cwe_ids`): CWE-863.
- **Affected** (`affected`): `transformers` from `0`, the first release, until 5.25.0, which fixes it.
- **What** (`details`): the `transformers serve` command does not enforce its `force_model` pin in its `/load_model` and `/v1/audio/transcriptions` handlers, so an unauthenticated client may load any local directory or Hub repository. Loaded models are never unloaded, which may exhaust host or GPU memory, and with `trust_remote_code` enabled the repository's code runs.
