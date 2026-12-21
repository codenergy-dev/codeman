---
title: HuggingFace transformers vulnerable to remote code execution
url: https://osv.dev/vulnerability/GHSA-29pf-2h5f-8g72
created_at: 2026-12-08T21:12:32-03:00
updated_at: 2026-12-08T21:12:32-03:00
tool: docs/web/tools/osv-dev.md
---

# HuggingFace transformers vulnerable to remote code execution

What Codeman relies on, in its own words, from `https://api.osv.dev/v1/vulns/GHSA-29pf-2h5f-8g72`, published 2026-05-26 by GitHub's database.

- **Aliases** (`aliases`): CVE-2026-4372, PYSEC-2026-2289. **Severity** (`database_specific.severity`): HIGH.
- **Affected** (`affected`): `transformers` from 0, fixed in 5.3.0.
- **What** (`details`): a model's `config.json` can set `_attn_implementation_internal` to a Hub repository the attacker controls; loading the model with `from_pretrained` then downloads and runs that repository's Python code.
