---
title: Lightricks/LTX-2.5-Diffusers at 6c8059a
url: https://huggingface.co/Lightricks/LTX-2.5-Diffusers/tree/6c8059af7e66620e0c6bab3237cd591e2fdf61b7
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# Lightricks/LTX-2.5-Diffusers at 6c8059a

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/Lightricks/LTX-2.5-Diffusers/revision/6c8059a…?blobs=true`)

- **`sha`:** `6c8059af7e66620e0c6bab3237cd591e2fdf61b7`.
- **`createdAt`:** 2026-07-26. **`lastModified`:** 2026-11-30.
- **`private`:** false. **`gated`:** "auto". **`disabled`:** false.
- **`cardData.license`:** `other`, `license_name` `ltx-2.x-community-license-agreement`, `license_link` `https://github.com/Lightricks/LTX-2/blob/main/LICENSE-2_x`.
- **`pipeline_tag`:** `text-to-video`. **`library_name`:** `diffusers`.
- **`tags`** include `diffusers:LTX2Pipeline`, the class in `model_index.json`.
- **`safetensors`:** `total` 18,987,859,200 parameters (BF16 18,987,859,200). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 5 | 9,699,405,446 |
| `audio_vae` | 2 | 106,508,477 |
| `connectors` | 5 | 12,689,009,662 |
| `diffusion_decoder` | 2 | 834,314,524 |
| `duration_head` | 2 | 3,808,717 |
| `latent_upsampler` | 2 | 995,743,621 |
| `processor` | 4 | 32,193,613 |
| `prompt_enhancer` | 6 | 10,209,057,360 |
| `scheduler` | 1 | 489 |
| `temporal_latent_upsampler` | 2 | 261,944,059 |
| `text_encoder` | 8 | 23,919,619,579 |
| `tokenizer` | 3 | 32,192,044 |
| `transformer` | 14 | 75,962,340,537 |
| `transformer_full` | 6 | 37,976,669,033 |
| `vae` | 2 | 1,452,234,674 |
| `vocoder` | 2 | 258,306,534 |

- **Total:** 174.43 GB (174,433,348,369 bytes).
- **License files:** none.
- **Pickled files** (`.bin`, `.pt`, `.pth`): none; weights are safetensors only.

## Why Codeman cannot use it

- **`cardData`:** `license` `other`, `license_name` `ltx-2.x-community-license-agreement`, `license_link` to `LICENSE-2_x` in Lightricks' GitHub repository; the Hub repository holds no license file. Gated (`auto`).
- A custom community license, not MIT or Apache-2.0; its terms were not read here, since the license field alone rules it out.
