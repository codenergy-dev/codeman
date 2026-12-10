---
title: Get request & usage metadata for a generation
url: https://openrouter.ai/docs/api/api-reference/generations/get-request-&-usage-metadata-for-a-generation
created_at: 2026-12-10T02:42:46-03:00
updated_at: 2026-12-10T02:42:46-03:00
tool: docs/web/tools/openrouter.md
---

# Get request & usage metadata for a generation

What Codeman relies on, in its own words. The page's license does not allow copying it.

- `GET https://openrouter.ai/api/v1/generation?id=<generation id>`, with an API key as the bearer token (OpenAPI `security`, `securitySchemes.apiKey`). The `id` is required, at most 128 characters, matching `^gen-[0-9A-Za-z-]+$` (OpenAPI `parameters`).
- `200` answers `data` (`GenerationResponse`), with among others: `id`, `api_type` (`completions`, `image`, `video`, `tts` and others, or null), `model`, `total_cost` (USD, required), `usage` (USD, required), `upstream_inference_cost`, `cancelled`, `streamed`, `finish_reason`, `tokens_prompt`, `tokens_completion`, the `native_tokens_*` counts, `is_byok` and `created_at` (OpenAPI `200` example and schema).
- Errors: `400`, `401`, `402`, `403` (the example says a management key lacks permission for the request), `404` (`Resource not found`), `429`, `500`, `502`, `524` and `529`, each with OpenRouter's error body (OpenAPI `responses`).
- The page does not say how soon after a request its generation can be read, nor whether a key can read another key's generations.
