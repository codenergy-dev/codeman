---
title: List all models and their properties
url: https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties
created_at: 2026-12-08T20:28:01-03:00
updated_at: 2026-12-08T20:28:01-03:00
tool: docs/web/tools/openrouter.md
---

# List all models and their properties

What Codeman relies on, in its own words. The page's license does not allow copying it.

- **Request:** `GET https://openrouter.ai/api/v1/models`. `output_modalities` takes a comma-separated list or `all`, and defaults to `text`; `input_modalities` and `endpoints` filter too (OpenAPI `parameters`).
- **`architecture`** (`ModelArchitecture`): `input_modalities`, `output_modalities` and `modality` (such as `text->text`) are required.
- **`OutputModality`** is one of `text`, `image`, `embeddings`, `audio`, `video`, `rerank`, `decisions`, `speech` and `transcription`; `InputModality` one of `text`, `image`, `file`, `audio` and `video` (schemas). There is no 3D modality.
- **`endpoints`**: the request API paths that serve the model, from the same rules the routers use (`Model.endpoints`).
- **`pricing`** (`PublicPricing`): USD strings, `prompt` and `completion` required; `image_output` per output image, `audio_output` per audio output token, `request` per request, among others.
- **`supported_voices`**: the voices of a text-to-speech model, null for others; **`hugging_face_id`** when listed (`Model`).
