---
title: torch 2.15.0
url: https://pypi.org/project/torch/2.15.0/
created_at: 2026-12-08T21:11:55-03:00
updated_at: 2026-12-08T21:11:55-03:00
tool: docs/web/tools/pypi.md
---

# torch 2.15.0

What Codeman relies on, in its own words, from PyPI's JSON API (`/pypi/torch/2.15.0/json`) and Integrity API. The metadata is the maintainers' word.

- **The wheel for Linux x86_64 and CPython 3.12** (`urls`): `torch-2.15.0-cp312-cp312-manylinux_2_28_x86_64.whl`, 539,172,785 bytes, SHA-256 `6d8c86f4e33a9f12a58149bd9b0d64351632b8eb44479be8ff85e5389932dd79`, uploaded 2026-10-28T15:17:47Z. Only wheels: no sdist.
- **Python** (`requires_python`): `>=3.11`.
- **License** (`license_expression`): Apache-2.0 AND Apache-2.0 WITH LLVM-exception AND BSD-2-Clause AND BSD-3-Clause AND BSL-1.0 AND ISC AND MIT AND Zlib.
- **Owners** (`ownership.roles`): `atalman`, `malfet`, `seemethere`, `soumith`, in the organization `meta-platforms`.
- **Dependencies** (`requires_dist`, without extras): `filelock`, `typing-extensions>=4.13.0`, `setuptools>=77.0.3`, `sympy>=1.13.3`, `networkx>=2.5.1`, `jinja2`, `fsspec>=0.8.5`, `cuda-toolkit[cublas,cudart,cufft,cufile,cupti,cusolver,cusparse,nvjitlink,nvrtc,nvtx]==13.2.2; platform_system == "Linux"`, `cuda-bindings<14,>=13.0.3; platform_system == "Linux" and python_version < "3.15"`, `nvidia-cudnn-cu13==9.26.0.51; platform_system == "Linux"`, `nvidia-cusparselt-cu13==0.8.1; platform_system == "Linux"`, `nvidia-nccl-cu13==2.30.7; platform_system == "Linux"`, `nvidia-nvshmem-cu13==3.7.2; platform_system == "Linux"`, `triton~=3.9.0; platform_system == "Linux" and python_version < "3.16"`.
- **Advisories** (`vulnerabilities`): none.
- **Provenance** (Integrity API, `/integrity/torch/2.15.0/<wheel>/provenance`): answers 404; no attestation.
- **The build on PyPI** (its `requires_dist` on Linux): CUDA 13.2, with the same `cuda-toolkit==13.2.2`, `nvidia-*-cu13` and `triton~=3.9.0` requirements as the `cu132` build on [PyTorch's index](../pytorch/torch-2-15-0-on-pytorch-s-index.md); the CPU build is only on PyTorch's index.
- **The CUDA libraries** it pulls (their `license_expression`): `LicenseRef-NVIDIA-Proprietary`, NVIDIA's license for redistributable CUDA components; `triton` is MIT.
