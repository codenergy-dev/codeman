---
title: VAST-AI/TripoSG at 2c1c516
url: https://huggingface.co/VAST-AI/TripoSG/tree/2c1c516d22d58db486a058d98d31bb6177344e06
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# VAST-AI/TripoSG at 2c1c516

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/VAST-AI/TripoSG/revision/2c1c516…?blobs=true`)

- **`sha`:** `2c1c516d22d58db486a058d98d31bb6177344e06`.
- **`createdAt`:** 2025-03-24. **`lastModified`:** 2025-03-28.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `mit`.
- **`pipeline_tag`:** `image-to-3d`. **`library_name`:** `diffusers`.
- **`tags`** include `diffusers:TripoSGPipeline`, the class in `model_index.json`.
- **`safetensors`:** `total` 1,439,556,160 parameters (F32 1,439,556,160). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 3 | 3,554 |
| `feature_extractor_dinov2` | 1 | 436 |
| `image_encoder_dinov2` | 2 | 1,217,523,992 |
| `scheduler` | 1 | 158 |
| `transformer` | 2 | 5,758,280,295 |
| `vae` | 2 | 970,685,803 |

- **Total:** 7.95 GB (7,946,494,238 bytes).
- **License files:** none.
- **Pickled files** (`.bin`, `.pt`, `.pth`): none; weights are safetensors only.

## Pipeline (`model_index.json`)

- `_class_name` `TripoSGPipeline`, written by diffusers `0.30.3`. Its transformer (`TripoSGDiTModel`), VAE (`TripoSGVAEModel`) and scheduler (`RectifiedFlowScheduler`) are classes of the `triposg` package in TripoSG's own repository, not of diffusers; the image encoder is `transformers` `Dinov2Model`, shipped in `image_encoder_dinov2/` (1.2 GB).
- Weights are float32: 1.44 billion parameters, 7.9 GB.

## The card (`README.md`)

- A short card pointing to the GitHub repository; `cardData.license` `mit`, `pipeline_tag` `image-to-3d`.
- What the code needs (background removal, mesh extraction, memory) is in [TripoSG's repository](../vast-ai-research/triposg-requirements-txt-at-fc5c409.md) and [its mesh extraction](../vast-ai-research/triposg-triposg-inference-utils-py-at-fc5c409.md).
