---
title: "huggingface/transformers: Arbitrary Code Execution During Model Initialization in the LightGlue Model Loading Path"
url: https://osv.dev/vulnerability/GHSA-fgcw-684q-jj6r
created_at: 2026-12-08T21:12:32-03:00
updated_at: 2026-12-08T21:12:32-03:00
tool: docs/web/tools/osv-dev.md
---

# huggingface/transformers: Arbitrary Code Execution During Model Initialization in the LightGlue Model Loading Path

What Codeman relies on, in its own words, from `https://api.osv.dev/v1/vulns/GHSA-fgcw-684q-jj6r`, published 2026-06-03 by GitHub's database.

- **Aliases** (`aliases`): CVE-2026-5241, PYSEC-2026-2290. **Severity** (`database_specific.severity`): HIGH.
- **Affected** (`affected`): `transformers` from 0, fixed in 5.5.0.
- **What** (`details`): loading a LightGlue model with `trust_remote_code=False` reads `trust_remote_code` from the model's own `config.json` and passes it to nested configuration loads, which can then run the repository's code.
