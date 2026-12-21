---
title: c10/cuda/CUDACachingAllocator.cpp at v2.14.1
url: https://github.com/pytorch/pytorch/blob/v2.14.1/c10/cuda/CUDACachingAllocator.cpp
created_at: 2026-12-17T14:36:30-03:00
updated_at: 2026-12-21T11:49:51-03:00
tool: docs/web/tools/pytorch.md
---

# c10/cuda/CUDACachingAllocator.cpp at v2.14.1

What Codeman relies on, in its own words: the file is larger than the repository should hold (199 KB). Each fact names the function it comes from.

## The limit of a process

- **What it counts** (`alloc_block`): the memory the allocator reserved, its cache included, plus the new block. What the process holds outside the allocator, such as its CUDA context, is not counted.
- **Its base** (`setMemoryFraction`): the GPU's total memory, as CUDA's device properties give it. A fraction of 1 sets no limit.
- **Reached, it is a lack of memory like the GPU's own** (`alloc_block`): the same `cudaErrorMemoryAllocation`.

## Before an allocation fails

When a block cannot be allocated, for the limit or for the GPU (`malloc`), the allocator releases cached blocks, enough for the block first and then all of them, and tries again each time. Only then does it raise the out-of-memory error. So a limit at or above what the tensors need costs time, not the job, unless the memory is too fragmented.

## Expandable segments

Read on 2026-12-21, with `c10/cuda/CUDAAllocatorConfig.h` and `c10/core/AllocatorConfig.cpp` at the same tag:

- **The setting:** `expandable_segments:True` in `PYTORCH_ALLOC_CONF`, or its older alias `PYTORCH_CUDA_ALLOC_CONF` (`AllocatorConfig.cpp`). Off by default.
- **Where it is not supported** (`CUDAAllocatorConfig::expandable_segments`): PyTorch warns once, "expandable_segments not supported on this platform", and allocates as without it.
- **The limit still applies** (`alloc_block`): an expandable block is refused, as any, when the memory reserved and the block's size would exceed the process's limit.
- **What it changes** (`get_free_block`, `try_allocate_expandable_block`): a segment that grows by mapping pages at its end, so that a block fits into one region instead of a piece the right size.
- **What a segment says of itself:** `torch.cuda.memory_snapshot()` gives each segment's `is_expandable` (`torch/csrc/cuda/Module.cpp`).
