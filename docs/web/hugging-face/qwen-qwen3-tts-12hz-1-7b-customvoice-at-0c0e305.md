---
title: Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice at 0c0e305
url: https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice/tree/0c0e3051f131929182e2c023b9537f8b1c68adfe
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice at 0c0e305

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice/revision/0c0e305…?blobs=true`)

- **`sha`:** `0c0e3051f131929182e2c023b9537f8b1c68adfe`.
- **`createdAt`:** 2026-01-21. **`lastModified`:** 2026-01-29.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `apache-2.0`.
- **`pipeline_tag`:** `text-to-speech`. **`library_name`:** absent.
- **`safetensors`:** `total` 1,916,676,352 parameters (BF16 1,916,676,352). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 9 | 3,837,923,213 |
| `speech_tokenizer` | 4 | 682,295,738 |

- **Total:** 4.52 GB (4,520,218,951 bytes).
- **License files:** none.
- **Pickled files** (`.bin`, `.pt`, `.pth`): none; weights are safetensors only.

## Configuration (`config.json`)

- `architectures` `Qwen3TTSForConditionalGeneration`, `model_type` `qwen3_tts`, `tts_model_type` `custom_voice`, `tts_model_size` `1b7`, `tokenizer_type` `qwen3_tts_tokenizer_12hz`.
- The speech tokenizer (codec) ships in `speech_tokenizer/` (0.68 GB); the talker is `model.safetensors` (3.83 GB, BF16).
- No `library_name`: the Hub does not tie it to transformers or diffusers.

## The card (`README.md`)

- **Variants** (model list): `CustomVoice` speaks with preset speakers and an optional style instruction; `VoiceDesign` builds a voice from a description; `Base` clones a voice from a reference clip and its transcript. Each comes in 1.7B and 0.6B (VoiceDesign in 1.7B only). Ten languages: Chinese, English, Japanese, Korean, German, French, Russian, Portuguese, Spanish, Italian.
- **Latency** (features): streaming with a first packet after one character, "as low as 97ms" end to end.
- **Package** ("Python Package Usage"): `pip install -U qwen-tts`, in a fresh Python 3.12 environment; `Qwen3TTSModel.from_pretrained(..., device_map="cuda:0", dtype=torch.bfloat16, attn_implementation="flash_attention_2")`, then `generate_custom_voice(text, language, speaker, instruct)` returns waveforms and a sample rate, written as WAV with `soundfile`. `get_supported_speakers()` lists the preset voices. FlashAttention 2 is recommended, not required.
- **vLLM** ("vLLM Usage"): vLLM-Omni supports Qwen3-TTS; at the time of the card, offline inference only.
- **Memory:** not stated.
- **License:** `cardData.license` `apache-2.0`; no `LICENSE` file in the repository.
