---
title: torch 2.14.1 on PyTorch's index
url: https://download.pytorch.org/whl/torch/
created_at: 2026-12-14T17:04:01-03:00
updated_at: 2026-12-14T17:04:01-03:00
tool: docs/web/tools/pytorch.md
---

# torch 2.14.1 on PyTorch's index

What Codeman relies on, in its own words, from `https://download.pytorch.org/whl/torch/`, the `cpu` and `cu130` pages, and the metadata of two of its wheels, read on 2026-12-14.

## Builds

- **Variants** (the index's links for `torch-2.14.1+<variant>` on CPython 3.12, `manylinux_2_28_x86_64`): `cpu`, `cu126`, `cu130` and `cu132` (CUDA 12.6, 13.0 and 13.2), `rocm7.2`, `rocm7.14` and `xpu`.
- **Hosts** (the links' targets): the files are served from `download-r2.pytorch.org`, as for 2.15.0.
- **No attestation:** the index carries a SHA-256 per file and per metadata file, and nothing that says who built the file.

## The two wheels for CPython 3.12

| Variant | File | SHA-256 (`#sha256=`) | Uploaded (`data-upload-time`) |
| --- | --- | --- | --- |
| `cpu` | `torch-2.14.1+cpu-cp312-cp312-manylinux_2_28_x86_64.whl` | `5a6363570c753812540a05eb82380e329469cbe668643e88111414c12627711f` | 2026-09-30T19:47:44Z |
| `cu130` | `torch-2.14.1+cu130-cp312-cp312-manylinux_2_28_x86_64.whl` | `5359b255ac68c0cabb8293952b38e00f0d1a570815cd87f19b61af702c071410` | 2026-09-30T20:24:05Z |

## Their metadata (`.whl.metadata`)

- **License** (`License-Expression`): `Apache-2.0 AND Apache-2.0 WITH LLVM-exception AND BSD-2-Clause AND BSD-3-Clause AND BSL-1.0 AND MIT`.
- **Python** (`Requires-Python`): `>=3.10`.
- **Both** (`Requires-Dist`): `filelock`, `typing-extensions>=4.10.0`, `setuptools>=77.0.3`, `sympy>=1.13.3`, `networkx>=2.5.1`, `jinja2`, `fsspec>=0.8.5`.
- **`cu130` only**, on Linux (`Requires-Dist`): `cuda-toolkit[cublas,cudart,cufft,cufile,cupti,curand,cusolver,cusparse,nvjitlink,nvrtc,nvtx]==13.0.3`, `cuda-bindings>=13.0.3,<14`, `nvidia-cudnn-cu13==9.24.0.43`, `nvidia-cusparselt-cu13==0.8.1`, `nvidia-nccl-cu13==2.30.7`, `nvidia-nvshmem-cu13==3.4.5`, and `triton~=3.8.0`. The CPU build has none of them.
