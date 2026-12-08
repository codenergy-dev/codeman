---
title: Multimodal Capabilities
url: https://openrouter.ai/docs/guides/overview/multimodal/overview
created_at: 2026-12-08T20:27:17-03:00
updated_at: 2026-12-08T20:27:17-03:00
tool: docs/web/tools/openrouter.md
---

# Multimodal Capabilities

What Codeman relies on, in its own words. The page's license does not allow copying it.

- **Generated outputs** OpenRouter lists: images, video (an asynchronous API) and speech (a dedicated endpoint, MP3 or PCM). Audio can also come out of chat models that have audio output ("Supported Modalities"). The page lists no 3D output.
- **Text-to-speech** has its own endpoint, `/api/v1/audio/speech`, compatible with OpenAI's Audio Speech API; video generation is `/api/v1/videos`, submit then poll ("Getting Started", "Frequently Asked Questions").
- **Pricing** of audio output is by output tokens ("How is multimodal content priced?"). Generation prices are on each modality's page.
