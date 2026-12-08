---
title: Errors and Debugging
url: https://openrouter.ai/docs/api_reference/errors-and-debugging
created_at: 2026-10-20T13:31:24-03:00
updated_at: 2026-12-08T20:53:41-03:00
tool: docs/web/tools/openrouter.md
---

# Errors and Debugging

What Codeman relies on, in its own words. The page's license does not allow copying it.

- An error's body is `{ "error": { "code": number, "message": string, "metadata"?: object } }`, and the HTTP status equals `error.code` when the request is invalid or the key or account is out of credits. Otherwise, the status is `200` and the error comes in the body or as an SSE event (the page's introduction).
- Codes ("Error codes"):

| Status | Meaning |
| --- | --- |
| 400 | Invalid or missing parameters |
| 401 | Invalid credentials: a disabled or invalid API key, or an expired OAuth session |
| 402 | The account or the API key has insufficient credits |
| 403 | Insufficient permissions, a guardrail block or a moderation flag |
| 408 | Timeout |
| 429 | Rate limited |
| 502 | The model is down or answered invalidly |
| 503 | No provider meets the routing requirements |

- `Retry-After` may come with `429`, `503`, and a `402` whose `error.metadata.limit_source` is `openrouter_in_flight_budget`; a `402` without it is not a case to retry ("Retry-After header").
- The asynchronous video API has its own statuses when a job is retrieved, such as `404` before it completes and `410` after its content expires; the [Video Generation API](video-generation-api.md) lists them ("Error codes").
- **Budget errors** ("Budget errors"): when a guardrail budget, a workspace budget or the key's own limit is spent, the request is refused with `403` before it reaches a provider. `error.metadata` carries `limit_source` (`openrouter_guardrail_budget`, `openrouter_workspace_budget` or `openrouter_key_limit`), `scope` (`key_limit` for the key's own limit, as `GET /api/v1/key` lists it), `limit_usd`, `spend_usd`, `resets_at` (`null` for a lifetime budget) and `remedy_hint`, which is for people: clients branch on `limit_source`. [Limits](limits.md#a-spent-key-limit-402-or-403) still names a `402` for a spent key limit too.
- **Typed error codes** ("Typed error codes"): a provider error carries a stable `error_type`; on chat completions, in `error.metadata.error_type`, also on a mid-stream SSE error event. `payment_required` maps to `402`; `permission_denied`, `content_policy_violation` and `refusal` to `403`.
