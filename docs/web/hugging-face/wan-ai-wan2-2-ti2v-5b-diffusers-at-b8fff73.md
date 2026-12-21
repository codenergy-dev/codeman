---
title: Wan-AI/Wan2.2-TI2V-5B-Diffusers at b8fff73
url: https://huggingface.co/Wan-AI/Wan2.2-TI2V-5B-Diffusers/tree/b8fff7315c768468a5333511427288870b2e9635
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# Wan-AI/Wan2.2-TI2V-5B-Diffusers at b8fff73

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/Wan-AI/Wan2.2-TI2V-5B-Diffusers/revision/b8fff73…?blobs=true`)

- **`sha`:** `b8fff7315c768468a5333511427288870b2e9635`.
- **`createdAt`:** 2025-07-28. **`lastModified`:** 2025-08-09.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `apache-2.0`.
- **`pipeline_tag`:** `text-to-video`. **`library_name`:** `diffusers`.
- **`tags`** include `diffusers:WanPipeline`, the class in `model_index.json`.
- **`safetensors`:** `total` 4,999,787,712 parameters (F32 4,999,787,712). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 3 | 19,992 |
| `assets` | 6 | 1,333,313 |
| `examples` | 1 | 250,628 |
| `scheduler` | 1 | 820 |
| `text_encoder` | 5 | 11,361,874,539 |
| `tokenizer` | 4 | 21,454,609 |
| `transformer` | 7 | 19,999,308,424 |
| `vae` | 2 | 2,818,779,509 |

- **Total:** 34.20 GB (34,203,021,834 bytes).
- **License files:** none.
- **Pickled files** (`.bin`, `.pt`, `.pth`): none; weights are safetensors only.

## Pipeline (`model_index.json`)

- `_class_name` `WanPipeline`, written by diffusers `0.35.0.dev0`, `expand_timesteps` true, no `transformer_2`: transformer `WanTransformer3DModel`, VAE `AutoencoderKLWan` (the Wan2.2 VAE), scheduler `UniPCMultistepScheduler`, text encoder `transformers` `UMT5EncoderModel` (11.4 GB of files), tokenizer `T5TokenizerFast`.
- Weights are stored in float32 (`safetensors` reports F32 only): 5.0 billion parameters across all components.

## The card (`README.md`)

- **What it does** (introduction): text to video and image to video in one 5B model, 720P at 24 fps (`1280*704` or `704*1280`); with an image it animates it, without one it generates from text.
- **Memory and time** (single-GPU inference; "Efficient High-Definition Hybrid TI2V"): the original code runs on "at least 24GB VRAM (e.g, RTX 4090)" with `--offload_model True --convert_model_dtype --t5_cpu`; without them it needs 80 GB. A 5-second 720P video takes "under 9 minutes on a single consumer-grade GPU". The per-GPU table of times and peaks is an image (`assets/comp_effic.png`), not text.
- **Usage** ("Running with Diffusers"): `WanPipeline.from_pretrained` in bfloat16 with the VAE in float32; 704×1280, `num_frames=121`, `num_inference_steps=50`, `guidance_scale=5.0`; `export_to_video(..., fps=24)` writes MP4. The card says it needed diffusers from source at the time.
- **License** ("License Agreement"): Apache-2.0; the publisher claims no rights over generated content. The card points to `LICENSE.txt`, which this Diffusers repository does not hold.
