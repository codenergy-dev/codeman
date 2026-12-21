---
title: torch 2.14.1
url: https://pypi.org/project/torch/2.14.1/
created_at: 2026-12-14T17:04:01-03:00
updated_at: 2026-12-14T17:04:01-03:00
tool: docs/web/tools/pypi.md
---

# torch 2.14.1

What Codeman relies on, in its own words, from PyPI's JSON API (`/pypi/torch/2.14.1/json`) and Integrity API, read on 2026-12-14. The metadata is the maintainers' word.

- **The wheel for Linux x86_64 and CPython 3.12** (`urls`): `torch-2.14.1-cp312-cp312-manylinux_2_28_x86_64.whl`, 554,618,695 bytes, SHA-256 `23011fe29a99b591eabb3a31a25080c62e2c2f0690a3c798744e5489dae50451`, uploaded 2026-09-30T17:53:06Z.
- **Python** (`requires_python`): `>=3.10`.
- **License** (`license_expression`): Apache-2.0 AND Apache-2.0 WITH LLVM-exception AND BSD-2-Clause AND BSD-3-Clause AND BSL-1.0 AND MIT.
- **Owners** (`ownership.roles`): `atalman`, `malfet`, `seemethere`, `soumith`, in the organization `meta-platforms`.
- **Dependencies** (`requires_dist`, without extras): `filelock`, `typing-extensions>=4.10.0`, `setuptools>=77.0.3`, `sympy>=1.13.3`, `networkx>=2.5.1`, `jinja2`, `fsspec>=0.8.5`, `cuda-toolkit[cublas,cudart,cufft,cufile,cupti,curand,cusolver,cusparse,nvjitlink,nvrtc,nvtx]==13.0.3; platform_system == "Linux"`, `cuda-bindings<14,>=13.0.3; platform_system == "Linux" and python_version < "3.15"`, `nvidia-cudnn-cu13==9.24.0.43; platform_system == "Linux"`, `nvidia-cusparselt-cu13==0.8.1; platform_system == "Linux"`, `nvidia-nccl-cu13==2.30.7; platform_system == "Linux"`, `nvidia-nvshmem-cu13==3.4.5; platform_system == "Linux"`, `triton~=3.8.0; platform_system == "Linux" and python_version < "3.15"`.
- **Advisories** (`vulnerabilities`): none.
- **Provenance** (Integrity API, `/integrity/torch/2.14.1/<wheel>/provenance`): answers 404; no attestation.
- **The build on PyPI** (its `requires_dist` on Linux): CUDA 13.0, with the same `cuda-toolkit==13.0.3`, `nvidia-*-cu13` and `triton~=3.8.0` requirements as the `cu130` build on [PyTorch's index](../pytorch/torch-2-14-1-on-pytorch-s-index.md); the CPU build is only on PyTorch's index.
