---
title: "fsspec: Server-Side Template Injection in ReferenceFileSystem leads to Remote Code Execution"
url: https://osv.dev/vulnerability/GHSA-27vj-qcqg-25rc
created_at: 2026-12-09T00:42:35-03:00
updated_at: 2026-12-09T00:42:35-03:00
tool: docs/web/tools/osv-dev.md
---

# fsspec: Server-Side Template Injection in ReferenceFileSystem leads to Remote Code Execution

What Codeman relies on, in its own words, from `https://api.osv.dev/v1/vulns/GHSA-27vj-qcqg-25rc`, published 2026-10-05 by GitHub's database.

- **Aliases** (`aliases`): CVE-2026-104851, PYSEC-2026-4217. **Severity** (`database_specific.severity`): HIGH.
- **Affected** (`affected`): `fsspec` from 0.9.0, fixed in 2026.6.0.
- **What** (`details`, Summary): `ReferenceFileSystem` renders fields of a Kerchunk references JSON document with an unsandboxed `jinja2.Template`; whoever controls that document, such as one opened from a URL with `fsspec.filesystem("reference", fo=URL)`, runs Python code on the machine that opens it.
- **Where Codeman meets it:** `datasets` 3.6.0, which `voxcpm` 2.0.3 pins below 4, requires `fsspec[http]<=2025.3.0`, so the tree cannot reach the fix.
