---
title: k2-fsa/OmniVoice at 3fc979d
url: https://huggingface.co/k2-fsa/OmniVoice/tree/3fc979d1cd72492cd679c5ac2611e0d7ac047ba1
created_at: 2026-12-09T00:39:30-03:00
updated_at: 2026-12-09T00:39:30-03:00
tool: docs/web/tools/hugging-face.md
---

# k2-fsa/OmniVoice at 3fc979d

What Codeman relies on, in its own words, from the Hub's model information at this commit, its small files (`config.json`, `tokenizer_config.json`, `audio_tokenizer/config.json`, `audio_tokenizer/README.md`, `audio_tokenizer/LICENSE`) and its card (`README.md`) at the same commit (see the tool).

## Model information (`/api/models/k2-fsa/OmniVoice/revision/3fc979d…?blobs=true`)

- **`sha`:** `3fc979d1cd72492cd679c5ac2611e0d7ac047ba1`.
- **`createdAt`:** 2026-03-30. **`lastModified`:** 2026-11-20.
- **`private`:** false. **`gated`:** false.
- **`cardData.license`:** none. The license is stated only in the card's text (below).
- **`pipeline_tag`:** `text-to-speech`. **`library_name`:** `omnivoice`, the package of [k2-fsa/OmniVoice](../k2-fsa/omnivoice-readme-md-at-5ba967c.md). **`cardData.base_model`:** `Qwen/Qwen3-0.6B`.
- **`safetensors`:** 612,577,288 parameters, F32 (8 of them I64).

## Files (`siblings`, with `blobs=true`)

| File | Bytes |
| --- | --- |
| `model.safetensors` | 2,450,344,112 (`lfs.sha256` `73083931…`) |
| `audio_tokenizer/model.safetensors` | 805,665,628 (`lfs.sha256` `fe7c5e87…`) |
| `tokenizer.json` | 11,423,986 |
| Small files: configurations, chat template, `audio_tokenizer/LICENSE`, cards, `.gitattributes` | 32,094 |

- **Pickled files:** none.
- **Code:** none; `transformers` 5 has the audio tokenizer's class (`HiggsAudioV2TokenizerModel`), so no `trust_remote_code`.

## Model (`config.json`, `audio_tokenizer/`)

- **`config.json`:** `model_type` `omnivoice`; `llm_config` is a Qwen3 model (28 layers, hidden size 1024); 8 audio codebooks of 1025 entries; `transformers_version` 5.3.0.
- **`audio_tokenizer/README.md`:** the folder is a byte-identical copy of `bosonai/higgs-audio-v2-tokenizer`, bundled so the model loads offline, under the Boson Higgs Audio 2 Community License. Its `config.json`: `model_type` `higgs_audio_v2_tokenizer`, `sample_rate` 24000.
- **`audio_tokenizer/LICENSE`:** the Boson Higgs Audio 2 Community License Agreement, based on the Meta Llama 3 Community License, whose terms it incorporates:
  - section 1.b.i: anyone distributing the materials, or a product or service that uses them, must ship the agreement and display "Built with Higgs Materials…"; a model built with them must have a name starting with "Higgs Audio 2";
  - section 1.b.iv: Meta's Llama 3 acceptable use policy applies; section 1.b.v: no use of the materials or their output to improve other large language models;
  - section 2: above 100,000 annual active users, the licensee must request a license from Boson AI, which it may refuse.

## The card (`README.md`)

- **Key Features:** over 600 languages (the `language` list includes `pt`); voice cloning from a short reference; voice design from speaker attributes; RTF "as low as 0.025".
- **Usage:** `OmniVoice.from_pretrained(...)` then `generate(text, ref_audio, ref_text)`; the output is 24 kHz.
- **License:** "Our code is released under the Apache 2.0 License. The pre-trained model is licensed under the CC-BY-NC due to constraints from its training data (e.g., Emilia)." Non-commercial weights.
- **Disclaimer:** forbids unauthorized cloning, impersonation and fraud.
