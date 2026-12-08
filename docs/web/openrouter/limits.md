---
title: Limits
url: https://openrouter.ai/docs/api_reference/limits
created_at: 2026-10-20T13:31:43-03:00
updated_at: 2026-12-08T20:53:10-03:00
tool: docs/web/tools/openrouter.md
---

# Limits

What Codeman relies on, in its own words. The page's license does not allow copying it.

## Kinds of limits

The page's opening table names three kinds:

| Kind | What it caps | Answer when spent |
| --- | --- | --- |
| Credit limits | The account's balance, a key's credit limit, and the in-flight spending budget | `402` |
| Budget limits | Caps an organization's admin sets (guardrail and workspace budgets), and the key's own limit once it is spent | `403` |
| Rate limits | Free-model requests, key management, per-IP bursts, DDoS protection | `429` |

## A spent key limit: `402` or `403`

The page names the key's own limit in both sections:

- "Handling 402 errors" says a `402` with `error.metadata.limit_source` `openrouter_key_limit` means the key's credit limit is exhausted.
- "Budget limits" lists the key's own limit, `limit`, as the last budget checked, "once its window is spent"; "Handling 403 budget errors" says a blocked request fails with `403` before it reaches a provider, with `limit_source` `openrouter_key_limit` for the key's own limit.

So a client that stops on a spent key accepts both: `402` or `403`, each with `limit_source` `openrouter_key_limit`.

## Credit limits

- **Sources** ("Credit limits"): the account's balance (a negative balance answers `402`, even for free models); the key's `limit`, `limit_reset` and `limit_remaining`; and the in-flight spending budget.
- **The in-flight budget** ("In-flight spending budget"): OpenRouter charges a request when it finishes, so it holds an estimate of each paid request's cost while it runs, then the actual cost for a short settlement window.
  - Chat requests are estimated from the input and `max_tokens`, up to a fixed cap.
  - Image API requests are held at the endpoint's estimated image cost.
  - Video jobs are held at the job's estimated cost, which grows with `duration` and `resolution` for most models, for as long as the job renders, until it completes, fails or is cancelled.
  - It applies only to some prepaid accounts: below a balance threshold, or new. Not to free models, BYOK-only requests, or enterprise, subscription or invoiced accounts.
- **A `402`'s `error.metadata`** ("In-flight spending budget", "Handling 402 errors"):
  - `limit_source` `openrouter_in_flight_budget` with `reason` `in_flight_budget_exhausted`: transient, with a `Retry-After` header.
  - `limit_source` `openrouter_credits`: the balance cannot cover the request, or with `reason` `weight_exceeds_budget`, the request alone exceeds the whole budget; retrying does not help.
  - `limit_source` `openrouter_key_limit`: the key's credit limit is exhausted.
  - Each also carries `remedy_hint`, text for people; clients branch on `limit_source`.

## Budget limits

- **Order** ("Budget limits"): guardrail budgets, then workspace budgets, then the key's own limit; the first one spent blocks. Windows are UTC: daily, weekly (Monday) or monthly.
- **`GET /api/v1/key`** ("Checking your budgets") lists every budget in `budgets` (`scope`, `limit_usd`, `spend_usd`, `remaining_usd`, `reset_interval`, `resets_at`), and `effective_budget`, the one that blocks first. `limit` and `limit_remaining` describe only the key's own limit. A key's `scope` for its own limit is `key_limit`.
- **A `403`'s `error.metadata`** ("Handling 403 budget errors"): `limit_source` (`openrouter_guardrail_budget`, `openrouter_workspace_budget` or `openrouter_key_limit`), `scope`, `limit_usd`, `spend_usd` and `resets_at`, and `remedy_hint`. There is no `Retry-After`: retrying before `resets_at` fails the same way.

## Rate limits

- **Key management** ("Rate limits"): creating, updating and deleting keys with a management key count toward a daily limit, 10,000 requests by default, reset at 00:00 UTC.
- **Per-IP bursts** ("Rate limits"): per minute and per client IP for key writes (`POST /api/v1/keys`, `PATCH` and `DELETE /api/v1/keys/{hash}`, the last two sharing a count), key reads, and `GET /api/v1/key` and `GET /api/v1/credits`. Key writes have the lower limits. These answers carry no `X-RateLimit-*` headers: wait a few seconds and retry with exponential backoff.
- **`429`** ("Handling 429 errors") comes from OpenRouter or from the upstream provider; `Retry-After` is present when every provider tried gave a retry hint. Once a stream has started, a rate limit arrives as an SSE event with `finish_reason: "error"` ("Mid-stream rate limits").

## Checking a key

`GET /api/v1/key` shows a key's `limit`, `limit_remaining`, usage, `budgets` and `effective_budget`, to watch them before requests fail ("Checking your limits"); see [Get current API key](get-current-api-key.md).
