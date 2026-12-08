---
title: openbmb/VoxCPM2 at 7936080
url: https://huggingface.co/openbmb/VoxCPM2/tree/7936080b41163874f38610f46f438e2c0757f9fd
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# openbmb/VoxCPM2 at 7936080

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/openbmb/VoxCPM2/revision/7936080…?blobs=true`)

- **`sha`:** `7936080b41163874f38610f46f438e2c0757f9fd`.
- **`createdAt`:** 2026-04-03. **`lastModified`:** 2026-11-09.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `apache-2.0`.
- **`pipeline_tag`:** `text-to-speech`. **`library_name`:** `voxcpm`.
- **`safetensors`:** `total` 2,290,004,544 parameters (BF16 2,290,004,544). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 9 | 4,960,731,830 |

- **Total:** 4.96 GB (4,960,731,830 bytes).
- **License files:** none.
- **Pickled files** (`.bin`, `.pt`, `.pth`): `audiovae.pth`.

## The card (`README.md`)

- **What it is** (introduction): a tokenizer-free, diffusion-autoregressive text-to-speech model, 2B parameters, 30 languages without a language tag, 48 kHz output; voice design from a description, and voice cloning from a reference clip.
- **Memory and speed** (model details table): "~8 GB" of VRAM; a real-time factor of about 0.30 on an RTX 4090, 0.13 with Nano-vLLM.
- **Package** (quick start): `pip install voxcpm`, then `VoxCPM.from_pretrained("openbmb/VoxCPM2", load_denoiser=False)`.
- **License** (license section): Apache-2.0, "free for commercial use".
- `audiovae.pth`, the audio VAE, is a pickled PyTorch file.
