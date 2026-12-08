---
title: "phonon:latest"
url: https://ollama.com/library/phonon:latest
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/ollama.md
---

# phonon:latest

What Codeman relies on, in its own words, from the model's manifest in Ollama's registry and its small layers (see the tool). The weights were not downloaded.

## Manifest (`registry.ollama.ai/v2/library/phonon/manifests/latest`)

- **Digest** (SHA-256 of the manifest's bytes): `58f58601e4e83c6d5c06f87ca91071e0a9acfd6d169515fd8eb3da27965b990e`.
- **Layers:** 223 `application/vnd.ollama.image.tensor` (safetensors tensors, one per layer), 3 `application/vnd.ollama.image.json` and 2 `application/vnd.ollama.image.license`: 112,861,569 bytes in all.

## Configuration (`config` blob)

- `model_format` `safetensors`, `requires` `0.40.9`, `capabilities` `["speech"]`, `generation_defaults.temperature` 0.3. So `/api/show` reports the capability `speech`, which Ollama reads from this field (`configCapabilities` in `server/images.go` at v0.40.10).

## The model (JSON layers)

- A model configuration with `languages` `["en"]`, a 6-layer flow language model (`flow_lm`, `d_model` 512), and a Mimi audio codec at a `sample_rate` of 24,000 Hz and a `frame_rate` of 12.5.
- A generation configuration written by transformers `5.21.0.dev0`.

## License (`application/vnd.ollama.image.license` layers)

- One layer is the Apache License, Version 2.0 (11,357 bytes).
- The other (11,487 bytes) names its source, "Gradium gradium/phonon-voices" at `huggingface.co/gradium/phonon-voices/tree/da6c9ec…`, followed by the Apache License, Version 2.0.

## Use

- Ollama's [Speech](speech.md) page: Ollama v0.40.9 or later, `ollama pull phonon`; the OpenAI-compatible `POST /v1/audio/speech` returns WAV; English voices from Gradium's 31M checkpoint.
