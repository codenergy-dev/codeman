---
title: accelerate 1.12.0
url: https://pypi.org/project/accelerate/1.12.0/
created_at: 2026-12-08T21:11:55-03:00
updated_at: 2026-12-08T21:11:55-03:00
tool: docs/web/tools/pypi.md
---

# accelerate 1.12.0

What Codeman relies on, in its own words, from PyPI's JSON API (`/pypi/accelerate/1.12.0/json`) and Integrity API. The metadata is the maintainers' word.

- **The wheel for Linux x86_64 and CPython 3.12** (`urls`): `accelerate-1.12.0-py3-none-any.whl`, 380,935 bytes, SHA-256 `3e2091cd341423207e2f084a6654b1efcd250dc326f2a37d6dde446e07cabb11`, uploaded 2025-11-21T11:27:44Z. An sdist too.
- **Python** (`requires_python`): `>=3.10.0`.
- **License** (`license`): Apache.
- **Owners** (`ownership.roles`): `Thomwolf`, `lysandre`, `muellerzr`, `sunmarc`.
- **Dependencies** (`requires_dist`, without extras): `numpy>=1.17`, `packaging>=20.0`, `psutil`, `pyyaml`, `torch>=2.0.0`, `huggingface_hub>=0.21.0`, `safetensors>=0.4.3`.
- **Advisories** (`vulnerabilities`): GHSA-4j2p-28q2-5m79, PYSEC-2026-3804.
- **Provenance** (Integrity API, `/integrity/accelerate/1.12.0/<wheel>/provenance`): answers 404; no attestation.
- `qwen-tts` 0.1.1 requires exactly this version.
- **Severity** (OSV.dev's record): GHSA-4j2p-28q2-5m79 (alias PYSEC-2026-3804) is moderate, a path traversal through a sharded checkpoint's `weight_map` in `load_checkpoint_in_model`; last affected 1.14.0.
