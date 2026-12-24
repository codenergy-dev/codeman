---
title: "Pillow: ImageMath integer division and modulo can trigger a hardware exception"
url: https://osv.dev/vulnerability/GHSA-rr9w-vmjp-9cg9
created_at: 2026-12-24T16:19:03-03:00
updated_at: 2026-12-24T16:19:03-03:00
tool: docs/web/tools/osv-dev.md
---

# Pillow: ImageMath integer division and modulo can trigger a hardware exception

What Codeman relies on, in its own words, from `https://api.osv.dev/v1/vulns/GHSA-rr9w-vmjp-9cg9`, published 2026-12-22 by GitHub's database.

- **Aliases** (`aliases`): CVE-2026-137940. **Severity** (`database_specific.severity`): MODERATE. **Weakness** (`database_specific.cwe_ids`): CWE-190.
- **Affected** (`affected`): `pillow` from `0`, last affected 13.0.0; no `fixed` event.
- **What** (`details`, Summary and Impact): ImageMath's integer divide and modulo check for a zero divisor but not for `INT32_MIN` divided by `-1`, which overflows and stops the process with a hardware exception (SIGFPE). A mode `I` image with that value can come from a crafted TIFF; only an application that runs such an ImageMath operation on untrusted pixels is affected.
