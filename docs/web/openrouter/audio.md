---
title: Audio
url: https://openrouter.ai/docs/guides/overview/multimodal/audio
created_at: 2026-12-08T20:27:51-03:00
updated_at: 2026-12-08T20:27:51-03:00
tool: docs/web/tools/openrouter.md
---

# Audio

What Codeman relies on, in its own words. The page's license does not allow copying it.

- **Audio output from chat models** goes through `POST /api/v1/chat/completions` with `modalities: ["text", "audio"]` and an `audio` object (`voice`, `format`); the Responses API does not take `audio` ("Audio Output", "Requesting Audio Output").
- **It requires streaming**, and `format` must then be `pcm16`: `mp3`, `wav`, `flac` and `opus` are refused upstream. Each chunk carries base64 audio and a transcript in `delta.audio` ("Streaming Chunk Format", "Audio Configuration Options").
- **For speech from text** with `mp3`, the page points to the [Text-to-Speech](text-to-speech.md) endpoint instead ("Audio Output").
