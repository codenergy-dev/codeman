---
title: optimum-intel-internal-testing/tiny-random-z-image at 25878e4
url: https://huggingface.co/optimum-intel-internal-testing/tiny-random-z-image/tree/25878e46f55a47d7286eb19ab3d47e8d8b3dfdfd
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# optimum-intel-internal-testing/tiny-random-z-image at 25878e4

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/optimum-intel-internal-testing/tiny-random-z-image/revision/25878e4…?blobs=true`)

- **`sha`:** `25878e46f55a47d7286eb19ab3d47e8d8b3dfdfd`.
- **`createdAt`:** 2026-08-24. **`lastModified`:** 2026-08-25.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `apache-2.0`.
- **`pipeline_tag`:** `text-to-image`. **`library_name`:** `diffusers`.
- **`tags`** include `diffusers:ZImagePipeline`, the class in `model_index.json`.
- **`safetensors`:** `total` 706,144 parameters (F32 706,144). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 3 | 1,946 |
| `scheduler` | 1 | 482 |
| `text_encoder` | 2 | 155,447 |
| `tokenizer` | 5 | 39,425 |
| `transformer` | 2 | 2,835,135 |
| `vae` | 2 | 1,535,925 |

- **Total:** 0.00 GB (4,568,360 bytes).
- **License files:** none.
- **Pickled files** (`.bin`, `.pt`, `.pth`): none; weights are safetensors only.

## Pipeline (`model_index.json`)

- `_class_name` `ZImagePipeline`, written by diffusers `0.39.0`, with the same components as `Tongyi-MAI/Z-Image-Turbo`: `ZImageTransformer2DModel`, `AutoencoderKL`, `Qwen3Model`, `Qwen2Tokenizer`, `FlowMatchEulerDiscreteScheduler`. So the same `ZImagePipeline` code loads it.
- Its weights are tiny and random, 4.6 MB in all: its images are noise. A test fixture of the OpenVINO integration (`optimum-intel`) team.
- **License:** `cardData.license` `apache-2.0` (the card holds only that); no `LICENSE` file.
