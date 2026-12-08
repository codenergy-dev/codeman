---
title: Video Generation API
url: https://openrouter.ai/docs/api_reference/videos
created_at: 2026-12-08T20:27:37-03:00
updated_at: 2026-12-08T20:27:37-03:00
tool: docs/web/tools/openrouter.md
---

# Video Generation API

What Codeman relies on, in its own words. The page's license does not allow copying it. The guide is [Video Generation](video-generation.md).

## Endpoints

| Method and path | Answer |
| --- | --- |
| `POST /api/v1/videos` | `202` with the job's `id` and `polling_url` |
| `GET /api/v1/videos/{jobId}` | `200` with `status` and, once completed, the download URLs |
| `GET /api/v1/videos/{jobId}/content` | `200` with the video's bytes, from the provider |
| `GET /api/v1/videos/models` | The models and their parameters |

("Endpoints")

## Lifecycle

- Statuses: `pending` and `in_progress` (in flight), `completed`, `failed`, `cancelled` and `expired` (terminal; `expired` passed its time limit). In flight, `status_detail` and `progress` may tell more ("Job lifecycle and statuses").
- Poll every 10 to 30 seconds and back off on `429`. A completed job can briefly read `in_progress` while its result is stored. Keep a timeout even with webhooks ("Polling and retrieval"). The page's own examples stop polling after 10 minutes ("End-to-end workflow").
- `polling_url` and the download URLs are absolute, on the job's regional host: use them as returned, and check that each matches the configured OpenRouter origin before sending the key ("End-to-end workflow").
- `unsigned_urls` need the bearer key and work while the record is kept; `urls`, when present, are signed links without a key, to treat as bearer secrets ("Downloading outputs: `urls` vs `unsigned_urls`").
- The stored copy expires at `expires_at`; after that the provider may still serve it, until it answers `410` ("Polling and retrieval").

## Errors

- Submit errors come before any job and are not charged: `400` (a value the model does not support, a malformed request, an `http://` reference URL, an unknown model), `401`, `402` (balance or key limit short of the estimate, with `Retry-After` when other jobs hold the budget), `403` (a key or guardrail spending limit reached, counting running jobs' holds; or a flagged prompt), `404`, `413`, `429` and `503` ("Errors from `POST /api/v1/videos`").
- A `5xx` at submit can leave the job started and billable: do not resubmit blindly ("Holds and charges").
- A failed job carries an `error` string, such as content moderation's refusal ("Failed jobs").

## Billing

- Prices are in `pricing_skus` of `GET /api/v1/videos/models`; most models charge per second of output, by resolution and with or without audio; some per token, per input image, or with a minimum per generation. The final charge is the poll's `usage.cost` ("How video is priced").
- No video model is free. Jobs are charged to the account's credits, and the balance and the key's limit must cover a hold placed at submit, which can exceed the estimate ("How video is priced").
- The hold counts toward the key's spend while the job runs. A job is billed when it completes with a usable video; a failed, cancelled or expired one is usually not, except output blocked by moderation that the provider bills ("Holds and charges").
