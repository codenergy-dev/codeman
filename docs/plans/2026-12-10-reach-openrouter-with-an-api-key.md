---
status: pending
created_at: 2026-12-10T02:44:50-03:00
updated_at: 2026-12-10T02:57:29-03:00
commit: 7d3beb2
---

# Reach OpenRouter with a regular API key

## Goal

Codeman reaches OpenRouter with a regular API key, `CODEMAN_OPENROUTER_API_KEY`, so `CODEMAN_OPENROUTER_MANAGEMENT_KEY` becomes optional. The key never enters the jail: a proxy in Codeman's step of the `agent` job injects it, meters each run by OpenRouter's reported cost, cuts the run off at its budget reservation, and reports its exact cost.

## Context

### Today

- `open-key` creates a [task key](../glossary.md#task-key) per run with the management key, limited to the run's [reservation](../budget/budget.md#reservations); `close-key` disables it and reads its cost and usage figures ([OpenRouter](../inference/openrouter.md)).
- The agent holds the task key in the jail (`OPENROUTER_API_KEY`, [`src/harness/opencode.ts`](../../src/harness/opencode.ts)). The [generator tools](../tasks/generator-tools.md#how-a-tool-reaches-its-generator) use the same key outside the jail ([`src/tools/openrouter.ts`](../../src/tools/openrouter.ts)).
- The [watch](../runs/agent.md#the-watch) reads the key's usage with `GET /api/v1/key`, which OpenRouter updates late.
- The management key is only in the key jobs; a leaked task key is bounded by its limit ([secrets](../security/secrets.md#the-runs-task-key-or-run-token), [risk 4](../security/risks.md#4-the-agent-can-send-its-task-key-out)).

### What this builds on

- **The Serverless gateway** already runs in the `agent` job, on the loopback, holds a long-lived key the agent never sees, and gives the agent a random run token ([Serverless](../inference/serverless.md#the-gateway-in-the-agent-job), [`src/inference/access.ts`](../../src/inference/access.ts)). Its `Gateway` ([`src/gateway/`](../../src/gateway/)) serves several runs, each with its token's hash, limit, meter and `GET /run`, answers `402` once spent ([the budget cut-off](../inference/self-hosted.md#the-budget-cut-off)), and hands its usage to `close-key` as `gateway-usage`.
- **OpenRouter's usage:** every chat completion carries `usage.cost`, in the response or in the stream's last chunk ([usage accounting](../web/openrouter/usage-accounting.md), [streaming](../web/openrouter/streaming.md)). `GET /api/v1/generation?id=` reads a request's `total_cost` with an API key ([get generation](../web/openrouter/get-request-usage-metadata-for-a-generation.md), recorded with this plan).
- **The 2026-12-08 plan** ([generators](2026-12-08-generate-images-video-audio-and-3d-on-pods.md), steps 11 and 13) added the OpenRouter tools and a live check. That check already reads `CODEMAN_OPENROUTER_API_KEY`, from Codeman's `E2E` environment ([OpenRouter check](../development/e2e/openrouter-check.md)): the secret this plan extends, which the maintainer defined on 2026-12-10 as a regular OpenRouter API key, used only by Codeman's code outside the jail. The check refuses a management key, or one with more than US$ 1 left: that is the check's own rule, not the secret's.

### How the media jobs report their cost

| Kind | Cost | Hold while running | Pages |
| --- | --- | --- | --- |
| Image | The poll's `usage.cost`, "when available"; all or nothing | At the endpoint's estimated image cost (in-flight budget) | [image generation](../web/openrouter/image-generation.md), [image job](../web/openrouter/create-an-image-generation-job.md) |
| Video | The completed poll's `usage.cost`; failed, cancelled or expired jobs usually not billed | At submit, from `duration` and `resolution`; counts toward the key's spend | [video generation](../web/openrouter/video-generation.md), [Videos API](../web/openrouter/video-generation-api.md) |
| Speech | No `usage` in the job: `GET /generation` by `generation_id` | Not documented; the balance is checked against the longest audio | [speech job](../web/openrouter/create-a-speech-generation-job.md), [text-to-speech](../web/openrouter/text-to-speech.md) |

Prices for an estimate before submitting: video `pricing_skus`, image endpoints' `pricing`, speech `pricing.completion` per character or second.

### Unknowns

1. Whether a chat completion's `id` is its generation ID for `GET /generation`, and how soon a generation can be read.
2. Whether `usage.cost` comes in a stream that ends in an error, or that the client aborts (aborting stops billing only for some providers).
3. Whether every image job's poll carries `usage.cost`.
4. Whether `GET /generation` with a regular key reads the generations of image and speech jobs (`api_type` `image`, `tts`).
5. How close an estimate from the catalog's prices comes to a video's or speech's real charge.
6. Whether OpenCode's `openrouter` provider honors `options.baseURL` ([providers](../web/opencode/providers.md) says any provider does; not checked in its source).
7. Whether a step input such as `${{ secrets.X != '' }}` delivers the secret to the job's runner.

### Trade-off

| | Management key (today) | API key (this plan) |
| --- | --- | --- |
| Where the long-lived key is | `open-key` and `close-key`, which run no LLM | Also Codeman's step in every OpenRouter `agent` job, outside the jail, with the isolation of the [Serverless key](../security/secrets.md#runpod-serverless-key): the repository's setup action and its own jobs can read it ([risk 3](../security/risks.md#3-jobs-of-the-repositorys-own-run-outside-the-sandbox)) |
| What the agent holds | A task key, usable from anywhere until `close-key` | A run token, usable only on the runner's loopback, during the run |
| Per-run hard limit | OpenRouter's, on the task key | Codeman's proxy; OpenRouter's only on the shared key, if the maintainer sets one |
| Worst case if leaked | Keys without limits, the account's keys changed | The key's own limit, or the account's credits |
| A run's cost | Read late, refreshed by later runs | Exact, from each response, at the run's end |

## Decisions

1. **Which requests use the API key when both keys are set.**
   - (a) All of a run's OpenRouter requests: the agent's model and the tools. The management key then only refreshes earlier task-key runs.
   - (b) The model only; the tools keep a task key. Two credentials and two meters per run.
   - (c) The task key, behind the proxy: OpenRouter's per-run limit stays, the agent still sees no key, and the API key is used only without the management key.
   - **Recommendation:** (a), the agreed direction, with one path. (c) has the smaller exposure; it can follow as its own plan.
2. **Where the proxy runs, and how the jail reaches it.**
   - (a) In Codeman's step of `agent`, on `127.0.0.1` at a random port, as the Serverless gateway: OpenCode takes an HTTP base URL, the token guards it.
   - (b) A Unix socket bound into the jail, as the chat and tools sockets, plus a relay in the jail that OpenCode can reach over HTTP: more parts, and no gain until the agent's network is restricted ([roadmap](../security/overview.md#roadmap) item 1).
   - **Recommendation:** (a), as one more meter kind of the existing `Gateway`; the tools' server, in the same process, charges the same run.
3. **The budget cut for chat requests,** whose cost is known only at their end.
   - (a) After the fact: once the run's summed cost reaches its limit, new requests get `402` `budget_exceeded`; requests in flight finish and count. The overshoot is bounded by the requests in flight; the watch's wrap-up at 90% usually stops the agent first.
   - (b) A hold per request, from the model's prices, the prompt's size and `max_tokens`, settled on its usage: a strict bound, but a rough estimate without a tokenizer, refusing requests early near the limit.
   - (c) (a), plus aborting streams at the limit: an aborted stream may lose its usage (unknown 2).
   - **Recommendation:** (a). The ledger records the real cost, even above the reservation.
4. **The budget cut for media jobs.**
   - (a) Before submitting, hold an estimate from the catalog's prices; refuse the call when it does not fit what remains. Settle with the poll's `usage.cost`, else `GET /generation`, else keep the estimate.
   - (b) No hold: count each job when it ends, and refuse later calls once spent. A video can overshoot by its whole cost.
   - **Recommendation:** (a). A model whose price cannot be estimated is refused as a tool under the API key.
5. **Concurrent runs on one key, and its own limit.** Every run of the organization shares the key; OpenRouter cannot limit one run.
   - (a) The ledger's reservations and the proxy are the per-run limits. The installation docs ask for a key limit with a monthly reset, near the organization's month, as a backstop. A refusal for the key's limit or the credits ends the run, reported as the account's limit, and blocks the task with that reason.
   - (b) Also, `open-key` reads `GET /api/v1/key` and refuses a run whose reservation does not fit `limit_remaining` less the open API-key runs: the key in `open-key` too.
   - **Recommendation:** (a). (b) adds exposure for a check the ledger mostly makes.
6. **What the ledger records, and `close-key`'s work.**
   - (a) The `agent` job reports the run's usage as `gateway-usage`: cost, tokens, requests, context length and throughput, measured by the proxy. `close-key` writes it, with no OpenRouter call. The ledger run gains `access: "api-key"`, additive, so refreshes from task keys skip it. A run with no report, such as a cancelled job, counts its whole limit, as a Serverless run's.
   - (b) `close-key` reads the cost from analytics or `GET /api/v1/key`: neither separates runs on a shared key.
   - (c) (a), plus `close-key` reads each generation's cost by ID: the key in `close-key`, and many requests.
   - **Recommendation:** (a). `close-key` keeps closing tools' pods and refreshing earlier runs.
7. **The watch.**
   - (a) It reads the proxy's `GET /run`, as for Serverless: exact and immediate.
   - (b) `GET /api/v1/key`: the shared key's usage says nothing of one run.
   - **Recommendation:** (a).
8. **The secret's placement.**
   - (a) Only Codeman's step in `agent` gets it, as the Serverless key, masked. The proxy makes the run token there; nothing new travels between jobs. `open-key` learns the path from a non-secret flag that `stage.yml` computes (unknown 7), and with only the API key no longer reports `missing-credentials` for OpenRouter.
   - (b) Also `open-key`, for decision 5 (b) and to check the key before reserving.
   - **Recommendation:** (a). Documented with its gap: risk 3 reaches the key; rotate it if a job of the repository's own got it.
9. **When OpenRouter's usage is missing from a response.**
   - (a) The proxy counts an estimate from the model's prices and the request's size, then reads `GET /generation` by the response's ID for up to a minute and settles; it keeps the estimate, with a warning, if that fails.
   - (b) Fail closed: the run gets `402` until the cost is known.
   - (c) Count nothing, with a warning: unbounded.
   - **Recommendation:** (a), falling back to (b) when the model's price is unknown.
10. **A live check of the proxy.** CI, and money.
    - (a) The dispatch-only OpenRouter check also sends a streamed and a plain chat request through the proxy with `CODEMAN_OPENROUTER_API_KEY`, and reads `GET /generation` for them and its media jobs, answering unknowns 1 to 4.
    - (b) Fakes only.
    - **Recommendation:** (a), under the check's US$ 1 cap.
11. **Where it is implemented.**
    - (a) On `features/multi-service-supervisor`, after the generators plan's step 18.
    - (b) On a branch of its own from `main`, once that branch merges.
    - **Recommendation:** (b): the generators' pull request stays reviewable, and this change to the security model gets its own review.

### Changes that need approval

| Change | Kind | Decision |
| --- | --- | --- |
| `CODEMAN_OPENROUTER_API_KEY`, passed by `stage.yml` and the pipeline template | Public interface, secrets | 1, 8 |
| `access` on a ledger run | Storage schema, additive | 6 |
| `GET /api/v1/generation` | External service already in use, new API | 4, 9 |
| The live check's proxy requests | CI, money | 10 |

## Steps

1. **Sources:** OpenRouter's get-generation page (recorded with this plan), and OpenCode's provider source at its pinned commit, for `options.baseURL` on `openrouter` (unknown 6). Done when the web documentation's tests pass.
2. **The meter:** a `cost` meter kind in [`src/gateway/usage.ts`](../../src/gateway/usage.ts) that sums each response's `usage.cost`, plain and streamed, with holds for estimates (decisions 3, 4, 9). Done when unit tests cover a plain and a streamed response, a missing usage settled and not settled, a hold settled, and the cut at the limit.
3. **The proxy:** the `Gateway` with OpenRouter as upstream, the key injected and the agent's `Authorization` dropped, only the chat routes and `GET /v1/models` forwarded, no redirect followed. Done when tests show the key in no answer or log, `401` for another token, `402` once spent, and other paths refused.
4. **The agent's access:** `agentAccess` starts the proxy for an API-key run, OpenCode gets its base URL and the run token, the watch reads `GET /run`, `finish` reports `gateway-usage`; a team's agents each get a run of one proxy. Done when tests cover a single agent and a team, and that `OPENROUTER_API_KEY` in the jail is the run token.
5. **The tools:** the OpenRouter client charges the run's meter: holds before submitting, settles from `usage.cost` or `GET /generation` (decision 4). Done when tests cover each kind, a refused hold, a speech job settled by its generation, and a failed video released.
6. **The key jobs:** the path choice (decisions 1, 8), `missing-credentials` with either key, the handle carrying the limit, `close-key` from `gateway-usage`, `access` in the ledger, refreshes skipping API-key runs. Done when tests cover the API key alone, both keys, and the management key alone unchanged.
7. **Workflows and templates:** `stage.yml` gives the key to Codeman's step in `agent` only; the template passes the new secret; the flag of decision 8 (unknown 7 checked first). Done when the workflow tests pass and no other job references the secret.
8. **E2E fakes and scenarios:** the fake OpenRouter takes a regular key, counts its usage across runs, sends `usage.cost` in plain and streamed answers, serves `GET /generation`, and can leave usage out. Scenarios: the API key alone, both keys, a run cut by the proxy, a missing usage, a video hold refused. Done when their unit tests pass; the maintainer decides whether and where the suite runs.
9. **The live check** (decision 10). Done when unit tests cover it with the fakes; the maintainer's dispatch records the answers to unknowns 1 to 4 here.
10. **Docs:** [OpenRouter](../inference/openrouter.md) (a section on the API key), [budget](../budget/budget.md) and [spend](../budget/spend.md), [the watch](../runs/agent.md#the-watch), [runs and jobs](../runs/runs-and-jobs.md), [generator tools](../tasks/generator-tools.md), [installation](../installation/setup.md) (the key and its limit), the glossary, and [the fakes](../development/e2e/fakes.md). Done when the docs tests pass.
11. **Security docs:** [secrets](../security/secrets.md) (the new credential, its jobs, gap and mitigation; the run token on OpenRouter), [risks](../security/risks.md) 3 and 4, and [the checklist](../security/overview.md#checklist). Done when the docs tests pass.
12. **Checks:** `npm run check` passes and `dist/` is current.

## Out of scope

- Proxying the task key when only the management key is set (decision 1 (c)).
- Restricting the agent's network ([roadmap](../security/overview.md#roadmap) item 1).
- A key per repository, BYOK, and OpenRouter's other APIs (Responses, Anthropic messages, embeddings).
- Analytics' usage figures for API-key runs: the proxy measures them instead.
- Removing the management key's path.
