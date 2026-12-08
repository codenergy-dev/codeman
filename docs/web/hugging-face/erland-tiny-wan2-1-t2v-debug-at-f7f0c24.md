---
title: Erland/tiny-wan2.1-t2v-debug at f7f0c24
url: https://huggingface.co/Erland/tiny-wan2.1-t2v-debug/tree/f7f0c2439a5728ad0ef1a009053128ee6eeb1889
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# Erland/tiny-wan2.1-t2v-debug at f7f0c24

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/Erland/tiny-wan2.1-t2v-debug/revision/f7f0c24…?blobs=true`)

- **`sha`:** `f7f0c2439a5728ad0ef1a009053128ee6eeb1889`.
- **`createdAt`:** 2026-05-09. **`lastModified`:** 2026-05-09.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `apache-2.0`.
- **`pipeline_tag`:** `text-to-video`. **`library_name`:** `diffusers`.
- **`tags`** include `diffusers:WanPipeline`, the class in `model_index.json`.
- **`safetensors`:** `total` 24,720 parameters (F32 24,720). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 3 | 2,797 |
| `scheduler` | 1 | 480 |
| `text_encoder` | 2 | 32,850,057 |
| `tokenizer` | 2 | 16,844,331 |
| `transformer` | 2 | 103,237 |
| `vae` | 2 | 262,787 |

- **Total:** 0.05 GB (50,063,689 bytes).
- **License files:** none.
- **Pickled files** (`.bin`, `.pt`, `.pth`): none; weights are safetensors only.

## Pipeline (`model_index.json`)

- `_class_name` `WanPipeline`, written by diffusers `0.37.1`, `expand_timesteps` false, no `transformer_2`: `WanTransformer3DModel`, `AutoencoderKLWan`, `UMT5EncoderModel`, `T5Tokenizer`. The same `WanPipeline` class as `Wan-AI/Wan2.2-TI2V-5B-Diffusers`, but configured like Wan2.1 (the TI2V-5B sets `expand_timesteps` true and uses the Wan2.2 VAE), so it covers the class and its loading, not that model's exact path.

## The card (`README.md`)

- "A randomly initialized, tiny Diffusers `WanPipeline` fixture" for load-path debugging, not for quality. Its example: 64×64, `num_frames=5`, `num_inference_steps=1`, `guidance_scale=1.0`, `max_sequence_length=8`.
- **License:** `cardData.license` `apache-2.0`; no `LICENSE` file. One user's repository, not an organization's.
