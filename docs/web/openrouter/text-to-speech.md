---
title: Text-to-Speech
url: https://openrouter.ai/docs/guides/overview/multimodal/tts
created_at: 2026-12-08T20:27:51-03:00
updated_at: 2026-12-08T20:27:51-03:00
tool: docs/web/tools/openrouter.md
---

# Text-to-Speech

What Codeman relies on, in its own words. The page's license does not allow copying it.

- **Endpoint:** `POST /api/v1/audio/speech`, compatible with OpenAI's Audio Speech API. It answers raw audio bytes by default, or JSON with a signed URL that expires after 24 hours when `output_delivery` is `url` (the introduction, "Response Format").
- **Models:** `GET /api/v1/audio/speech/models` lists the public speech models with their parameters and voices; `GET /api/v1/models?output_modalities=speech` lists them in the general catalog ("Via the Speech Models API", "Via the Models API").
- **Request** ("Request Parameters"): `model` and `input` (required); `voice`, required unless the provider has a default, and model-specific; `instructions`; `response_format`: `mp3`, `pcm` (the default) or `wav` (Gemini TTS only; HeyGen Voice and Gemini TTS refuse `mp3`); `speed`; `input_references` for voice cloning; `provider`.
- **Response headers:** `Content-Type` (`audio/mpeg`, `audio/pcm`, `audio/wav`, or `application/json` for a URL) and `X-Generation-Id` ("Response Format").
- **Signed URLs** are bearer links. Under zero data retention, OpenRouter falls back to raw bytes, so check `Content-Type` before parsing JSON ("Signed URL Output").
- **Non-speech audio:** Seed Audio 1.0 treats `input` as a prompt that can describe sound effects, ambience or a scene, up to 120 seconds ("Non-Speech Prompts"). The page describes no music generation.
- **Pricing:** most models per character of input, some per second of audio, shown in the models API's `pricing.completion`. OpenRouter checks the balance against the longest audio the model can make before the request runs ("Pricing").
