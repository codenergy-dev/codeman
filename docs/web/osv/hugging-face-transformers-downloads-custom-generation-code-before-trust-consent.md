---
title: Hugging Face Transformers downloads custom generation code before trust consent
url: https://osv.dev/vulnerability/GHSA-x9r9-c232-4q39
created_at: 2026-12-08T21:12:32-03:00
updated_at: 2026-12-08T21:12:32-03:00
tool: docs/web/tools/osv-dev.md
---

# Hugging Face Transformers downloads custom generation code before trust consent

What Codeman relies on, in its own words, from `https://api.osv.dev/v1/vulns/GHSA-x9r9-c232-4q39`, published 2026-09-01 by GitHub's database.

- **Aliases** (`aliases`): CVE-2026-80047, PYSEC-2026-4174. **Severity** (`database_specific.severity`): HIGH.
- **Affected** (`affected`): `transformers` from 4.49.0, last affected 5.8.1; no `fixed` event.
- **What** (`details`): `load_custom_generate()` writes a repository's `custom_generate/generate.py` to the modules cache before the `trust_remote_code` check; running it stays gated, but the file stays and could later run in a trusted load.
