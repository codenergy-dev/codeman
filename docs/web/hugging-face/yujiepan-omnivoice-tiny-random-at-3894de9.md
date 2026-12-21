---
title: yujiepan/omnivoice-tiny-random at 3894de9
url: https://huggingface.co/yujiepan/omnivoice-tiny-random/tree/3894de9c0abf5207920339b9a3b30ae026e08f07
created_at: 2026-12-09T00:39:30-03:00
updated_at: 2026-12-09T00:39:30-03:00
tool: docs/web/tools/hugging-face.md
---

# yujiepan/omnivoice-tiny-random at 3894de9

What Codeman relies on, in its own words, from the Hub's model information at this commit and its card (`README.md`) at the same commit (see the tool).

## Model information (`/api/models/yujiepan/omnivoice-tiny-random/revision/3894de9…?blobs=true`)

- **`sha`:** `3894de9c0abf5207920339b9a3b30ae026e08f07`. **`lastModified`:** 2026-04-11.
- **`private`:** false. **`gated`:** false. **`cardData.license`:** none. **`cardData.base_model`:** `k2-fsa/OmniVoice`.
- **`safetensors`:** 1,372,592 parameters, F32.
- **Files:** `model.safetensors` (5,495,352 bytes, `lfs.sha256` `d626de7b…`), `audio_tokenizer/model.safetensors` (6,666,464 bytes, `lfs.sha256` `d0478f3b…`), `tokenizer.json` (11,423,986 bytes, the same `lfs.sha256` as OmniVoice's), configurations and the card. No pickled files, no code.
- `tiny-random/omnivoice` (`5a90615`) has the same file sizes, uploaded by the same author on the same day.

## The card (`README.md`)

- "This tiny model is intended for debugging. It is randomly initialized using the configuration adapted from k2-fsa/OmniVoice."
- It shows the script that built it: OmniVoice's text tokenizer, and both configurations shrunk before random initialization; the audio tokenizer's configuration comes from OmniVoice's `audio_tokenizer/config.json`.
