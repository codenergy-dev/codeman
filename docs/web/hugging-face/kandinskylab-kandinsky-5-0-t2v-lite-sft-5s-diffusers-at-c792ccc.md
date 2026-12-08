---
title: kandinskylab/Kandinsky-5.0-T2V-Lite-sft-5s-Diffusers at c792ccc
url: https://huggingface.co/kandinskylab/Kandinsky-5.0-T2V-Lite-sft-5s-Diffusers/tree/c792cccbb6417a349699014250f493e5e9f89eb5
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# kandinskylab/Kandinsky-5.0-T2V-Lite-sft-5s-Diffusers at c792ccc

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/kandinskylab/Kandinsky-5.0-T2V-Lite-sft-5s-Diffusers/revision/c792ccc…?blobs=true`)

- **`sha`:** `c792cccbb6417a349699014250f493e5e9f89eb5`.
- **`createdAt`:** 2025-10-01. **`lastModified`:** 2026-10-12.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `mit`.
- **`pipeline_tag`:** absent. **`library_name`:** `diffusers`.
- **`tags`** include `diffusers:Kandinsky5T2VPipeline`, the class in `model_index.json`.
- **`safetensors`:** `total` 2,007,702,848 parameters (F32 278,808,064, BF16 1,728,894,784). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 3 | 12,060 |
| `assets` | 11 | 2,095,520 |
| `scheduler` | 1 | 140 |
| `text_encoder` | 11 | 16,584,494,912 |
| `text_encoder_2` | 8 | 6,842,826,725 |
| `tokenizer` | 5 | 11,486,369 |
| `tokenizer_2` | 5 | 3,711,059 |
| `transformer` | 2 | 4,573,130,969 |
| `vae` | 2 | 985,944,586 |

- **Total:** 29.00 GB (29,003,702,340 bytes).
- **License files:** none.
- **Pickled files** (`.bin`, `.pt`, `.pth`): `text_encoder_2/pytorch_model.bin`.

## Pipeline (`model_index.json`)

- `_class_name` `Kandinsky5T2VPipeline`, written by diffusers `0.33.0.dev0`: transformer `Kandinsky5Transformer3DModel`, VAE `AutoencoderKLHunyuanVideo`, two text encoders (`transformers` `Qwen2_5_VLForConditionalGeneration` and `CLIPTextModel`).
- `safetensors` reports 2.0 billion parameters; most of the 29 GB is the text encoders (16.6 GB for Qwen2.5-VL, 6.8 GB for CLIP); the transformer is 4.6 GB. The CLIP folder also holds a pickled `pytorch_model.bin`.

## The card (`README.md`)

- **Usage:** `Kandinsky5T2VPipeline.from_pretrained` at 512×768; the card lists sibling checkpoints (pretrain, SFT, distilled, no-CFG). Text to video only in this repository.
- **Memory and time:** not stated on this card.
- **License:** `cardData.license` `mit`; no `LICENSE` file in the repository.
