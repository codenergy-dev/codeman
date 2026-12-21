---
title: Transformers save_pretrained path traversal allows arbitrary file writes through chat template names
url: https://osv.dev/vulnerability/GHSA-xrqw-3rrv-vx5w
created_at: 2026-12-08T21:12:32-03:00
updated_at: 2026-12-08T21:12:32-03:00
tool: docs/web/tools/osv-dev.md
---

# Transformers save_pretrained path traversal allows arbitrary file writes through chat template names

What Codeman relies on, in its own words, from `https://api.osv.dev/v1/vulns/GHSA-xrqw-3rrv-vx5w`, published 2026-08-02 by GitHub's database.

- **Aliases** (`aliases`): CVE-2026-9856, PYSEC-2026-3929. **Severity** (`database_specific.severity`): HIGH.
- **Affected** (`affected`): `transformers` from 0, fixed in 5.10.0.
- **What** (`details`): `save_pretrained` of a tokenizer or processor uses the keys of a `chat_template` dictionary from `tokenizer_config.json` as file names, so a crafted repository writes files outside the target directory when saved.
