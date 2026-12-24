---
title: "transformers: src/transformers/integrations/hub_kernels.py at 7c10499"
url: https://github.com/huggingface/transformers/blob/7c10499824af65dad91c0f7e0122ab6282d5994c/src/transformers/integrations/hub_kernels.py
created_at: 2026-12-24T16:17:06-03:00
updated_at: 2026-12-24T16:17:06-03:00
tool: docs/web/tools/github-repositories.md
---

# transformers: src/transformers/integrations/hub_kernels.py at 7c10499

What Codeman relies on, in its own words: the file is 37 KB. At `v5.27.1` (commit `7c10499824af65dad91c0f7e0122ab6282d5994c`), the version the generators lock; the file is identical in the 5.27.1 wheel on PyPI. License: Apache-2.0 (`LICENSE` at the commit).

- **An environment switch, on by default** (`_kernels_enabled`): Hub kernels are enabled unless `USE_HUB_KERNELS` is set to something other than `1`, `true`, `y`, `yes` or `on`; unset, it counts as `YES`. `kernelize` and `register_kernel_mapping_transformers` raise when it is off (`_ensure_kernels_enabled`), and `lazy_load_kernel` loads nothing.
- **The default mapping** (`_build_kernel_mapping`): layers that transformers marks for Hub kernels are mapped to repositories of `kernels-community` on the Hub, by version, not by revision: `liger-kernels` for `RMSNorm`, `activation` for `SiLU`, `GeLU` and other activations, `rotary` for rotary embeddings, `fla`, `mamba-ssm`, `dynamic-conv1d`, `deformable-detr` and others; plus `Atlas-Inference/gdn` at a pinned revision with `trust_remote_code=True`. Every entry is for `cuda`, `rocm` or `xpu`: none for `cpu`.
- **Loading** (`kernelize`): it calls the `kernels` package's `kernelize` with `KernelizeFallback.ALL`, which keeps a layer's own forward when no kernel maps to its device.
