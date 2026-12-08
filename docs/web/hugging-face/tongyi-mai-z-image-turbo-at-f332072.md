---
title: Tongyi-MAI/Z-Image-Turbo at f332072
url: https://huggingface.co/Tongyi-MAI/Z-Image-Turbo/tree/f332072aa78be7aecdf3ee76d5c247082da564a6
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# Tongyi-MAI/Z-Image-Turbo at f332072

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/Tongyi-MAI/Z-Image-Turbo/revision/f332072…?blobs=true`)

- **`sha`:** `f332072aa78be7aecdf3ee76d5c247082da564a6`.
- **`createdAt`:** 2025-11-25. **`lastModified`:** 2026-01-30.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `apache-2.0`.
- **`pipeline_tag`:** `text-to-image`. **`library_name`:** `diffusers`.
- **`tags`** include `diffusers:ZImagePipeline`, the class in `model_index.json`.
- **`safetensors`:** `total` 6,154,908,736 parameters (F32 6,154,908,736). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 3 | 16,338 |
| `assets` | 11 | 51,345,993 |
| `scheduler` | 1 | 173 |
| `text_encoder` | 6 | 8,045,015,784 |
| `tokenizer` | 4 | 15,881,072 |
| `transformer` | 5 | 24,619,740,330 |
| `vae` | 2 | 167,667,707 |

- **Total:** 32.90 GB (32,899,667,397 bytes).
- **License files:** none.
- **Pickled files** (`.bin`, `.pt`, `.pth`): none; weights are safetensors only.

## Pipeline (`model_index.json`)

- `_class_name` `ZImagePipeline`, written by diffusers `0.36.0.dev0`: transformer `ZImageTransformer2DModel`, VAE `AutoencoderKL`, scheduler `FlowMatchEulerDiscreteScheduler`, text encoder `transformers` `Qwen3Model` (`text_encoder/config.json`: `model_type` `qwen3`, `hidden_size` 2560), tokenizer `Qwen2Tokenizer`.
- The transformer's files hold 24.6 GB because they are stored in float32 (`safetensors` reports F32 only); the card loads them in bfloat16.

## The card (`README.md`)

- **What it is** (model list): a distilled Z-Image that needs 8 function evaluations, with "sub-second" latency on H800 GPUs, and that "fits comfortably within 16G VRAM consumer devices". Text to image only; bilingual text rendering (English and Chinese).
- **Usage** (diffusers section): `ZImagePipeline.from_pretrained(..., torch_dtype=torch.bfloat16)`, 1024×1024, `num_inference_steps=9` ("8 DiT forwards"), `guidance_scale=0.0`. `pipe.enable_model_cpu_offload()` is the documented option for devices with less memory.
- **Library:** the card asks for diffusers from source; it says both pull requests that add Z-Image have been merged into a diffusers release.
- **License:** `cardData.license` `apache-2.0`. The repository holds no `LICENSE` file; inference code is diffusers' (Apache-2.0).
