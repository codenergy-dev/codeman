---
title: Qwen/Qwen-Image-2.1 at d26bb61
url: https://huggingface.co/Qwen/Qwen-Image-2.1/tree/d26bb61231c349cf6b7896fa83353113880e1ba3
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# Qwen/Qwen-Image-2.1 at d26bb61

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/Qwen/Qwen-Image-2.1/revision/d26bb61…?blobs=true`)

- **`sha`:** `d26bb61231c349cf6b7896fa83353113880e1ba3`.
- **`createdAt`:** 2026-09-14. **`lastModified`:** 2026-09-30.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `other`, `license_name` `qwen-research`, `license_link` `LICENSE`.
- **`pipeline_tag`:** `text-to-image`. **`library_name`:** `diffusers`.
- **`tags`** include `diffusers:QwenImage21Pipeline`, the class in `model_index.json`.
- **`safetensors`:** `total` 7,115,124,736 parameters (BF16 7,115,124,736). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 4 | 15,615 |
| `assets` | 1 | 3,332,800 |
| `processor` | 9 | 15,884,996 |
| `scheduler` | 1 | 485 |
| `text_encoder` | 7 | 17,534,409,013 |
| `transformer` | 4 | 14,230,315,061 |
| `vae` | 2 | 1,350,991,591 |

- **Total:** 33.13 GB (33,134,949,561 bytes).
- **License files:** `LICENSE` (7,831 bytes).
- **Pickled files** (`.bin`, `.pt`, `.pth`): none; weights are safetensors only.

## Why Codeman cannot use it

- **`LICENSE`:** the "Qwen RESEARCH LICENSE AGREEMENT", released 2026-09-20. It grants use "FOR NON-COMMERCIAL PURPOSES ONLY" (section 2.a), "Non-Commercial" meaning research or evaluation (section 1.i); commercial use needs a separate license (section 2.b).
- Earlier Qwen-Image releases, such as `Qwen/Qwen-Image-2512`, were `apache-2.0`; this one is not.
