---
title: Hugging Face Datasets folder-based builders allow path traversal through file_name metadata
url: https://osv.dev/vulnerability/GHSA-379c-qx7v-6h59
created_at: 2026-12-09T00:42:35-03:00
updated_at: 2026-12-09T00:42:35-03:00
tool: docs/web/tools/osv-dev.md
---

# Hugging Face Datasets folder-based builders allow path traversal through file_name metadata

What Codeman relies on, in its own words, from `https://api.osv.dev/v1/vulns/GHSA-379c-qx7v-6h59`, published 2026-07-24 by GitHub's database.

- **Aliases** (`aliases`): CVE-2026-66007, PYSEC-2026-3716. **Severity** (`database_specific.severity`): MODERATE.
- **Affected** (`affected`): `datasets` from 0, fixed in 5.0.1.
- **What** (`details`): folder-based dataset builders join a `file_name` metadata value to the dataset directory without validating it, so crafted values with `..` read arbitrary local files, which `save_to_disk` or `push_to_hub` then embed in their output.
- **Where Codeman meets it:** `voxcpm` 2.0.3 requires `datasets>=3,<4`, which resolves to 3.6.0.
