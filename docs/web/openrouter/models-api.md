---
title: Models API
url: https://openrouter.ai/docs/api_reference/models
created_at: 2026-12-08T20:28:01-03:00
updated_at: 2026-12-08T20:28:01-03:00
tool: docs/web/tools/openrouter.md
---

# Models API

What Codeman relies on, in its own words. The page's license does not allow copying it.

- **Catalogs:** `GET /api/v1/models` (public, filtered), `GET /api/v1/model/{author}/{slug}` (one model, resolving aliases and variants), and one per kind: `/api/v1/images/models`, `/api/v1/videos/models`, `/api/v1/audio/speech/models`, among others ("Catalog endpoints").
- **`output_modalities`** filters the catalog: `text` (the default), `image`, `video`, `speech`, `transcription`, `audio`, `embeddings`, `rerank`, `decisions`, or `all`. Without it, only text-output models are listed ("Query parameters", "Modality filtering guide").
- **`endpoints`** filters by the API paths a model serves, such as `/api/v1/images` or `/api/v1/audio/speech` ("Query parameters").
- **Audio's three modalities** ("Important distinction: `audio` vs `speech` vs `transcription`"):
  - `speech`: text-to-speech models on `POST /api/v1/audio/speech`, which return audio files;
  - `transcription`: speech-to-text models;
  - `audio`: conversational models that take or emit audio through chat completions or responses. The page's examples include `openai/gpt-audio` and `google/lyria-3-clip-preview`.
