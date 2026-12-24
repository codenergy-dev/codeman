---
title: "transformers: src/transformers/modeling_utils.py at 7c10499"
url: https://github.com/huggingface/transformers/blob/7c10499824af65dad91c0f7e0122ab6282d5994c/src/transformers/modeling_utils.py
created_at: 2026-12-24T16:17:06-03:00
updated_at: 2026-12-24T16:17:06-03:00
tool: docs/web/tools/github-repositories.md
---

# transformers: src/transformers/modeling_utils.py at 7c10499

What Codeman relies on, in its own words: the file is 283 KB. At `v5.27.1` (commit `7c10499824af65dad91c0f7e0122ab6282d5994c`), the version the generators lock; the file is identical in the 5.27.1 wheel on PyPI. License: Apache-2.0 (`LICENSE` at the commit).

- **Hub kernels by default** (`PreTrainedModel.from_pretrained`): `use_kernels` defaults to `None`, which becomes `True` while Hub kernels are enabled ([hub_kernels.py](transformers-src-transformers-integrations-hub-kernels-py-at-7c10499.md)), and `False` when `USE_HUB_KERNELS` turns them off, with a warning if `use_kernels=True` was asked. 5.24.1 defaulted to `False`.
- **What it does** (`set_use_kernels`): with `use_kernels` true, the model registers the default mapping and is kernelized on its device: each marked layer whose device has a kernel is replaced by one loaded from the Hub.
