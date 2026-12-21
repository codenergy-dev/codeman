---
title: torchvision 0.29.1
url: https://pypi.org/project/torchvision/0.29.1/
created_at: 2026-12-14T17:04:01-03:00
updated_at: 2026-12-14T17:04:01-03:00
tool: docs/web/tools/pypi.md
---

# torchvision 0.29.1

What Codeman relies on, in its own words, from PyPI's JSON API (`/pypi/torchvision/0.29.1/json`) and Integrity API, and the `cpu` and `cu130` pages of PyTorch's index, read on 2026-12-14. The metadata is the maintainers' word.

- **The wheel for Linux x86_64 and CPython 3.12** (`urls`): `torchvision-0.29.1-cp312-cp312-manylinux_2_28_x86_64.whl`, 7,430,669 bytes, SHA-256 `6c717bd68dddaebbd9525377a17a84e38a291a33a218f59fdb76e8bb41e61c99`, uploaded 2026-09-30T17:57:11Z. Only wheels: no sdist.
- **Python** (`requires_python`): `!=3.14.1,>=3.10`.
- **License** (`license`): BSD.
- **Owners** (`ownership.roles`): `atalman`, `malfet`, `seemethere`, `soumith`, `ezyang`, in the organization `meta-platforms`.
- **Dependencies** (`requires_dist`, without extras): `numpy`, `torch>=2.14.0`, `pillow!=8.3.*,>=5.3.0`.
- **Advisories** (`vulnerabilities`): none.
- **Provenance** (Integrity API, `/integrity/torchvision/0.29.1/<wheel>/provenance`): answers 404; no attestation.
- **PyTorch's builds** (the index's links): `torchvision-0.29.1+cpu-cp312-cp312-manylinux_2_28_x86_64.whl`, SHA-256 `ef220d4b21878c58947851beb7337382897159105f012f0c9c07bf7e84174d7e`, uploaded 2026-09-30T15:46:11Z; `torchvision-0.29.1+cu130-cp312-cp312-manylinux_2_28_x86_64.whl`, SHA-256 `ce6b51d5ffad41eb1d22ff61cb304415a95c1bfa431dc00a80c8ece06822c3b7`, uploaded 2026-09-30T15:46:27Z. Released with torch 2.14.1; the newest torchvision on the `cu130` page. 0.29.2 has only `cpu` and `cu132` builds, and PyPI's 0.29.2 wheel is the CUDA 13.2 one (its `version.py` says `0.29.2+cu132`, and it bundles `libcudart.so.13` of that build).
