---
title: optimum-intel-internal-testing/tiny-random-qwen3-tts-customvoice at f4d8afa
url: https://huggingface.co/optimum-intel-internal-testing/tiny-random-qwen3-tts-customvoice/tree/f4d8afa7c703e16da75e4523a38fb4843e448290
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# optimum-intel-internal-testing/tiny-random-qwen3-tts-customvoice at f4d8afa

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/optimum-intel-internal-testing/tiny-random-qwen3-tts-customvoice/revision/f4d8afa…?blobs=true`)

- **`sha`:** `f4d8afa7c703e16da75e4523a38fb4843e448290`.
- **`createdAt`:** 2026-09-18. **`lastModified`:** 2026-09-18.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `apache-2.0`.
- **`pipeline_tag`:** absent. **`library_name`:** absent.
- **`safetensors`:** `total` 5,236,496 parameters (BF16 5,236,496). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 9 | 14,941,461 |
| `speech_tokenizer` | 4 | 4,601,628 |

- **Total:** 0.02 GB (19,543,089 bytes).
- **License files:** none.
- **Pickled files** (`.bin`, `.pt`, `.pth`): none; weights are safetensors only.

## Files

- The same layout as `Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice`: `config.json`, `generation_config.json`, `model.safetensors` (10.5 MB), the tokenizer files, and `speech_tokenizer/` with its own `model.safetensors` (4.6 MB). So the same `Qwen3TTSModel` code path loads it; its audio is noise.
- A test fixture of the OpenVINO integration (`optimum-intel`) team.
- **License:** `cardData.license` `apache-2.0` (the card holds only that); no `LICENSE` file.
