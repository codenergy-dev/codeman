---
title: kernels 0.19.3
url: https://pypi.org/project/kernels/0.19.3/
created_at: 2026-12-24T16:16:03-03:00
updated_at: 2026-12-24T16:16:03-03:00
tool: docs/web/tools/pypi.md
---

# kernels 0.19.3

What Codeman relies on, in its own words, from PyPI's JSON API (`/pypi/kernels/0.19.3/json`) and Integrity API. The metadata is the maintainers' word.

- **The wheel for Linux x86_64 and CPython 3.12** (`urls`): `kernels-0.19.3-cp312-cp312-manylinux2014_x86_64.manylinux_2_17_x86_64.whl`, 2,672,287 bytes, SHA-256 `93e947f89d41afb366e51578def8bc992ee8acb053e47ca4dd7199656037b40e`, uploaded 2026-12-16T09:27:48Z. An sdist too.
- **Python** (`requires_python`): `>=3.10`.
- **License** (`license`): Apache-2.0.
- **Owners** (`ownership.roles`): `danieldk`, `lysandre`.
- **Dependencies** (`requires_dist`, without extras): `huggingface-hub>=1.32.0`, `packaging>=20.0`, `pyyaml>=6`, `tomli>=2.0; python_full_version < "3.11"`, `typing-extensions>=4.0; python_full_version < "3.11"`, `tomlkit>=0.13.3`.
- **Advisories** (`vulnerabilities`): none.
- **Provenance** (Integrity API, `/integrity/kernels/0.19.3/<wheel>/provenance`): answers 200, so the wheel has a PEP 740 attestation, published from `huggingface/kernels`'s `publish_kernels.yml`.
- **Native code:** each wheel is built per CPython and platform, with a Rust extension, `kernels/_rust.cpython-312-x86_64-linux-gnu.so`; the wheel carries a CycloneDX SBOM of its 267 crates (`kernels-0.19.3.dist-info/sboms/`). It installs a `kernels` command (`console_scripts`).
- The latest release at least 7 days old on 2026-12-24, and the latest release; 0.19.2 is from the same day.
