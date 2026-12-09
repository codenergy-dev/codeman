---
title: openbmb/VoxCPM2 at 7936080
url: https://huggingface.co/openbmb/VoxCPM2/tree/7936080b41163874f38610f46f438e2c0757f9fd
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-09T00:39:03-03:00
tool: docs/web/tools/hugging-face.md
---

# openbmb/VoxCPM2 at 7936080

What Codeman relies on, in its own words, from the Hub's model information at this commit, its small files (`config.json`, `tokenizer_config.json`, `tokenization_voxcpm2.py`) and its card (`README.md`) at the same commit (see the tool).

## Model information (`/api/models/openbmb/VoxCPM2/revision/7936080…?blobs=true`)

- **`sha`:** `7936080b41163874f38610f46f438e2c0757f9fd`.
- **`createdAt`:** 2026-04-03. **`lastModified`:** 2026-11-09.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `apache-2.0`. No license file in the repository.
- **`pipeline_tag`:** `text-to-speech`. **`library_name`:** `voxcpm`, the package of [OpenBMB/VoxCPM](../openbmb/voxcpm-readme-md-at-19b6bf7.md).
- **`safetensors`:** 2,290,004,544 parameters, all BF16.

## Files (`siblings`, with `blobs=true`)

| File | Bytes |
| --- | --- |
| `model.safetensors` | 4,580,080,592 (`lfs.sha256` `f7f964cf…`) |
| `audiovae.pth` | 376,951,122 (`lfs.sha256` `94b5d51e…`) |
| `tokenizer.json` | 3,676,772 |
| `config.json`, `tokenizer_config.json`, `special_tokens_map.json`, `tokenization_voxcpm2.py`, `README.md`, `.gitattributes` | 23,344 |

- **Pickled files:** `audiovae.pth`, the audio VAE. The `voxcpm` package loads it with `torch.load(..., weights_only=True)`, and prefers an `audiovae.safetensors`, which this commit does not have.
- **Code:** `tokenization_voxcpm2.py`, a `LlamaTokenizerFast` subclass that splits multi-character Chinese tokens, for serving frameworks such as vLLM. The `voxcpm` package does not load it: it builds `LlamaTokenizerFast` from `tokenizer.json` and splits the tokens itself, so no `trust_remote_code`.
- **Everything else is in the repository:** no separate tokenizer, codec or vocoder repository.

## Model (`config.json`)

- **`architecture`:** `voxcpm2`. A MiniCPM-4 language model (`lm_config`: 28 layers, hidden size 2048, vocabulary 73,448), an 8-layer residual language model, a 12-layer local encoder and a 12-layer local diffusion transformer (`dit_config.cfm_config.solver`: `euler`).
- **`audio_vae_config`:** `sample_rate` 16000 (reference audio in), `out_sample_rate` 48000 (audio out).
- **`max_length`:** 8192. **`dtype`:** `bfloat16`. **`device`:** `cuda`, which the package falls back from when CUDA is missing.

## The card (`README.md`)

- **Highlights:** "tokenizer-free, diffusion autoregressive", 2B parameters, 30 languages, 48 kHz output, trained on over 2 million hours of speech.
- **Languages (Supported Languages):** 30, Portuguese among them, with no language tag in the input; and nine Chinese dialects.
- **Voices:** voice design from a description in parentheses at the start of the text, with no reference audio; cloning from a short reference clip, optionally with style guidance; "ultimate cloning" from a clip and its transcript. Quick Start's first example generates from the text alone, with neither (Quick Start, Text-to-Speech).
- **Model Details:** VRAM about 8 GB; RTF about 0.30 on an RTX 4090, 0.13 with Nano-vLLM; LM token rate 6.25 Hz.
- **Performance:** the card claims state-of-the-art or competitive results on Seed-TTS-eval, CV3-eval, InstructTTSEval and MiniMax's multilingual test, and points to the GitHub README for the tables.
- **License:** Apache-2.0, "free for commercial use".
- **Limitations:** voice design and style control vary between runs; instability with very long or very expressive inputs; impersonation, fraud and disinformation are "strictly forbidden", a request, not a license term.
