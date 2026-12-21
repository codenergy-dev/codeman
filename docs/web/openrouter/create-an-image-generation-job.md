---
title: Create an image generation job
url: https://openrouter.ai/docs/api/api-reference/images/create-an-image-generation-job
created_at: 2026-12-08T20:27:17-03:00
updated_at: 2026-12-08T20:27:17-03:00
tool: docs/web/tools/openrouter.md
---

# Create an image generation job

What Codeman relies on, in its own words. The page's license does not allow copying it.

- **Request:** `POST https://openrouter.ai/api/v1/images/jobs` with an API key as the bearer token (OpenAPI `servers`, `security`). The body is the same as `POST /images` (`ImageGenerationRequest`).
- **Answer:** `202` with a job (`ImageGenerationJobResponse`): `id` and `generation_id` (`gen-img-…`), `polling_url` (absolute, on the job's regional host), and `status`: `pending`, `in_progress`, `completed` or `failed` (OpenAPI `responses`, schema).
- **Polling:** `GET /images/jobs/{jobId}`, through the returned `polling_url`, until `completed` or `failed` (the operation's description).
- **Outputs** are always signed download URLs: `urls`, in output order, usable without a key until `expires_at`, to be treated as secrets; `usage`; `error` once failed (schema).
- **Refused with `400`** when URLs cannot be issued: `stream: true`, zero data retention on the request, account or guardrails, or no stored URLs for the account. A job never routes to a zero-data-retention endpoint (description).
- **Time limit:** at 15 minutes, OpenRouter starts cancelling the job; keep polling until `completed` or `failed`. Completed results stay readable for 24 hours at most, or until `expires_at` (description).
- **Errors** of the submit: `400`, `401`, `402`, `403`, `404`, `413`, `429`, `500`, `502`, `524` (edge timeout) and `529` (OpenAPI `responses`).
