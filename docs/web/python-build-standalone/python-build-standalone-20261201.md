---
title: python-build-standalone 20261201
url: https://github.com/astral-sh/python-build-standalone/releases/tag/20261201
created_at: 2026-12-08T21:00:33-03:00
updated_at: 2026-12-08T21:00:33-03:00
tool: docs/web/tools/github-releases.md
---

# python-build-standalone 20261201

What the generators on pods rely on, in its own words, from GitHub's API on 2026-12-08. See the [python-build-standalone tool](../tools/python-build-standalone.md); the [earlier release](python-build-standalone-20261013.md) served the multi-service pods experiment.

## The release

From `GET /repos/astral-sh/python-build-standalone/releases/tags/20261201`, the latest release on 2026-12-08:

| Field | Value |
| --- | --- |
| `published_at` | 2026-12-01T17:37:37Z: 7 days old on 2026-12-08 |
| `immutable` | `true` |
| `target_commitish` | `f629dd15aab2fc16cfaf0ac089b620702e08d379` |
| Assets | 991 archives and `SHA256SUMS` |

- **Python versions** (the `install_only_stripped` archives for `x86_64-unknown-linux-gnu`): 3.11.18, 3.12.16, 3.13.18, 3.14.10, 3.15.2 and 3.16.0a2.
- **Earlier releases:** 20261124, 20261123, 20261110 and 20261026.

## The asset for CPython 3.12

| Field | Value |
| --- | --- |
| `name` | `cpython-3.12.16+20261201-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz` |
| `size` | 34,760,539 bytes |
| `digest` | `sha256:9c494efad4224aa6f6ed2e0083ff26abd2a743c6698451fd99758974b453a617` |
| `SHA256SUMS` | lists the same SHA-256 for this name; the file itself has SHA-256 `a051a3a0f56c2c3af4f2cc27c5a169a27ed08262b7b1fda8d1c4fae9386df544` |

- The archive downloaded on 2026-12-08 has that SHA-256. It holds one directory, `python/`, of about 103 MB extracted.
- It bundles pip 26.3 (`ensurepip/_bundled/pip-26.3-py3-none-any.whl` and `site-packages/pip-26.3.dist-info`).

## Attestations

`GET /repos/astral-sh/python-build-standalone/attestations/sha256:9c494efa…` lists 2 Sigstore bundles:

- `predicateType` `https://slsa.dev/provenance/v1`, from the workflow `.github/workflows/release.yml` at `refs/heads/main`, resolved to commit `f629dd15aab2fc16cfaf0ac089b620702e08d379`, the release's `target_commitish`; one statement covers 990 subjects.
- `predicateType` `https://in-toto.io/attestation/release/v0.2`, covering 992 subjects.

## The repository

From `GET /repos/astral-sh/python-build-standalone`: license `MPL-2.0` (the tag's `LICENSE` says "Mozilla Public License Version 2.0"), created 2018-12-18, last push 2026-12-08, 4596 stars, not archived.
