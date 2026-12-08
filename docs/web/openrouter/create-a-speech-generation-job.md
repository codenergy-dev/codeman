---
title: Create a speech generation job
url: https://openrouter.ai/docs/api/api-reference/tts/create-a-speech-generation-job
created_at: 2026-12-08T20:27:51-03:00
updated_at: 2026-12-08T20:27:51-03:00
tool: docs/web/tools/openrouter.md
---

# Create a speech generation job

What Codeman relies on, in its own words. The page's license does not allow copying it.

- **Request:** `POST https://openrouter.ai/api/v1/audio/speech/jobs` with an API key as the bearer token; the body is `POST /audio/speech`'s (the operation's description, OpenAPI `servers`, `security`).
- **Answer:** `202` with a job (`SpeechGenerationJobResponse`): `id` and `generation_id` (`gen-tts-…`), `polling_url` on the job's regional host, and `status`: `pending`, `in_progress`, `completed` or `failed` (schema).
- **Polling:** `GET /audio/speech/jobs/{jobId}`, through `polling_url`, until `completed` or `failed`. Once completed: `url`, a signed download link usable without a key until `expires_at`, to treat as a secret, and `media_type` such as `audio/mpeg`. The job has no `usage`; its cost is read with `GET /generation` by `generation_id` (schema).
- **Refused with `400`:** zero data retention anywhere on the request, account or guardrails; no workspace to store the audio; `stream_format: "sse"`, `timestamp_granularities` and `separate_tracks` (description).
- **Time limit:** a job still running after 15 minutes is cancelled and fails; results stay readable for 24 hours (description).
- **Errors** of the submit: `400`, `401`, `402`, `403`, `429` and `500` (OpenAPI `responses`).
