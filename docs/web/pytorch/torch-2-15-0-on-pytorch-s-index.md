---
title: torch 2.15.0 on PyTorch's index
url: https://download.pytorch.org/whl/torch/
created_at: 2026-12-08T21:00:22-03:00
updated_at: 2026-12-08T21:00:22-03:00
tool: docs/web/tools/pytorch.md
---

# torch 2.15.0 on PyTorch's index

What Codeman relies on, in its own words, from `https://download.pytorch.org/whl/torch/` and the metadata of two of its wheels, read on 2026-12-08.

## Builds

- **Variants** (the index's links for `torch-2.15.0+<variant>`): `cpu`, `cu132` and `cu134` (CUDA 13.2 and 13.4), `rocm7.14`, `rocm10.0` and `xpu`. Each for CPython 3.11 to 3.15, and the free-threaded 3.14t and 3.15t, on `manylinux_2_28_x86_64`.
- **Hosts** (the links' targets): the files are served from `download-r2.pytorch.org`, not from `download.pytorch.org`, which serves only the index.
- **No attestation:** the index carries a SHA-256 per file and per metadata file, and nothing that says who built the file.
- **The latest before it:** 2.14.1, with `cu126`, `cu130` and `cu132`.

## The two wheels for CPython 3.12

| Variant | File | SHA-256 (`#sha256=`) | Uploaded (`data-upload-time`) |
| --- | --- | --- | --- |
| `cpu` | `torch-2.15.0+cpu-cp312-cp312-manylinux_2_28_x86_64.whl` | `0955c7e3446326293f48af18fad67872fa31dee5a36a87690eb9e5be8b465be3` | 2026-10-28T13:18:39Z |
| `cu132` | `torch-2.15.0+cu132-cp312-cp312-manylinux_2_28_x86_64.whl` | `84936484ed0a2e55fc89f29c7e580be2eff4fb4c9c2c46c88849cf8062281f96` | 2026-10-28T13:23:20Z |

## Their metadata (`.whl.metadata`)

- **License** (`License-Expression`): `Apache-2.0 AND Apache-2.0 WITH LLVM-exception AND BSD-2-Clause AND BSD-3-Clause AND BSL-1.0 AND ISC AND MIT AND Zlib`, with a `License-File` per bundled third-party project.
- **Python** (`Requires-Python`): `>=3.11`.
- **Both** (`Requires-Dist`): `filelock`, `typing-extensions>=4.13.0`, `setuptools>=77.0.3`, `sympy>=1.13.3`, `networkx>=2.5.1`, `jinja2`, `fsspec>=0.8.5`.
- **`cu132` only**, on Linux (`Requires-Dist`): `cuda-toolkit[cublas,cudart,cufft,cufile,cupti,cusolver,cusparse,nvjitlink,nvrtc,nvtx]==13.2.2`, `cuda-bindings>=13.0.3,<14`, `nvidia-cudnn-cu13==9.26.0.51`, `nvidia-cusparselt-cu13==0.8.1`, `nvidia-nccl-cu13==2.30.7`, `nvidia-nvshmem-cu13==3.7.2`, and `triton~=3.9.0`. The CPU build has none of them.
