---
title: "OmniVoice: omnivoice/models/omnivoice.py at 5ba967c"
url: https://github.com/k2-fsa/OmniVoice/blob/5ba967c4d5b0f08244ae856b033eea583d1e4517/omnivoice/models/omnivoice.py
created_at: 2026-12-09T00:43:39-03:00
updated_at: 2026-12-09T00:43:39-03:00
tool: docs/web/tools/github-repositories.md
---

# OmniVoice: omnivoice/models/omnivoice.py at 5ba967c

What Codeman relies on, in its own words: the file is about 67 KB, Apache-2.0 like the rest of the repository ([LICENSE](omnivoice-license-at-5ba967c.md)), and byte-identical to the module in the `omnivoice` 0.2.1 wheel.

- **The model:** `OmniVoice` is a `transformers` `PreTrainedModel` whose `llm` is built with `AutoModel.from_config` (Qwen3 for the released weights), plus audio embeddings and heads; it imports `HiggsAudioV2TokenizerModel` from `transformers`, which needs `transformers` 5.3.0 or later.
- **`from_pretrained`:** a local folder is used as is, any other name goes through `snapshot_download`. It loads the text tokenizer with `AutoTokenizer`, and the audio tokenizer and feature extractor from the folder's `audio_tokenizer/`; when that folder is missing, it downloads `eustlb/higgs-audio-v2-tokenizer`. `sampling_rate` comes from the feature extractor: 24000.
- **Speech recognition:** `load_asr_model` builds a `transformers` pipeline on `openai/whisper-large-v3-turbo` by default; `create_voice_clone_prompt` calls it when a reference audio comes without its transcript, which downloads that model.
- **`generate`:** three modes: cloning (`ref_audio`, `ref_text`, or a saved `voice_clone_prompt`), voice design (`instruct`), and neither, where the model picks a voice. `language` is optional; `num_step` defaults to 32 decoding steps.
- **`VoiceClonePrompt.load`:** `torch.load(..., weights_only=True)`.
