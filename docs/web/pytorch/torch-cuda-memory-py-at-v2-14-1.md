---
title: torch/cuda/memory.py at v2.14.1
url: https://github.com/pytorch/pytorch/blob/v2.14.1/torch/cuda/memory.py
created_at: 2026-12-17T14:36:30-03:00
updated_at: 2026-12-17T14:36:30-03:00
tool: docs/web/tools/pytorch.md
---

# torch/cuda/memory.py at v2.14.1

What Codeman relies on, in its own words: the file is larger than the repository should hold (66 KB).

## `set_per_process_memory_fraction(fraction, device=None)`

- It limits what PyTorch's caching allocator takes of one GPU in this process: the GPU's total memory times `fraction`, a `float` from 0 to 1. Any other type is a `TypeError`, any other value a `ValueError`.
- An allocation beyond it raises PyTorch's out-of-memory error ([the allocator](c10-cuda-cudacachingallocator-cpp-at-v2-14-1.md)).
- It starts CUDA in the process when it has not started (`_lazy_init`).
