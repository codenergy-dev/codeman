---
status: completed
created_at: 2026-11-27T16:05:00-03:00
updated_at: 2026-11-28T18:10:00-03:00
commit: 7cffbde
---

# Leave a margin on cached fits

## Goal

A pod that starts from the [cache of fits](../settings/pod-engines.md#the-cache-of-fits) starts with a context a little below the cached one when that context was bounded by the GPU's memory. A host with slightly less free memory than the one that found the fit then serves at once, without a restart.

## Context

- **The cache.** It keeps the context that fitted the same settings before, keyed by the image, the model, the GPU type and the engine's settings (`#cachedFit` and `#reportFit` in `src/inference/selfhosted.ts`; `LAYOUT.context` in `src/store/layout.ts`). `open-key` reads it and gives it to the pod as `CODEMAN_FIT`.
- **How a cached context is used.**
  - vLLM starts with it, without auto-fit. When the K/V cache then holds fewer than `max-num-seqs` requests of it, the gateway restarts vLLM with a smaller one ([memory](../settings/vllm.md#memory)).
  - Ollama checks it like any other try ([the cache of fits](../settings/pod-engines.md#the-cache-of-fits)).
- **Hosts differ.** Salad's hosts run Windows with WSL2, which reserves part of the GPU's memory, by an amount that is not documented and varies. The same GPU type can leave a few hundred MB more or less.
- **What a restart costs.** On vLLM, 2 to 3 minutes the first time ([starting](../settings/vllm.md#starting)), and on Salad a start must serve within 25 minutes of the group's creation ([self-termination](../inference/pods.md#self-termination)).

### What the live test showed (2026-11-26)

| Pod | Context | The K/V cache held | Starts | Served after |
| --- | --- | --- | --- | --- |
| The first Salad vLLM pod, by auto-fit | 131200 | 132552 tokens: 1.01 requests | 1 | 20.6 minutes |
| The second, on another host, from the cache | 131200, then 129600 | 130950 tokens at 131200: 0.998 requests | 2 | 21.7 minutes |

The Salad Ollama pods' cached 262144 tokens was the model's own context, with memory to spare, and served at once.

### What the code does today (read on 2026-11-27)

- **Two readers.** `open-key` reads the cache in `#cachedContext` for vLLM and in `#cachedFit` for Ollama (`src/inference/selfhosted.ts`). The margin applies in both.
- **The record.** Both engines already record `modelContextLength` when the gateway's report has it: Ollama's always does (`/api/show`), vLLM's only after an auto-fit, whose lines say it. A vLLM pod that starts from the cache and then restarts with a smaller context reports a search without it, as the second Salad pod of the live test did, and its record loses the model's own context.
- **vLLM's gateway** starts with the cached context as it is given, whatever the number, and restarts with a smaller one only when its K/V cache holds fewer than `max-num-seqs` requests of it (`prepareVllm` in `src/gateway/vllm.ts`).
- **Ollama's gateway** tries the cached context as it is given when the digest matches and it is not above the model's own, before any multiple of 4096 (`searchContext` in `src/gateway/fit.ts`). It reports `cache` when that first load fits, and searches the multiples below it otherwise.
- **No compounding.** A cached start that serves writes nothing, so the record keeps the context found by the search, and the next pod starts again from it less the margin. Only a start whose reduced context still does not serve searches and records what it found, which the next pod then reduces.
- **No gateway change.** Both gateways take a reduced `CODEMAN_FIT` as it is, so the pods' images and gateways stay as they are.

## Decisions

### Answered by the responsible person on 2026-11-27

1. **A margin, optional, with a default of 10%.**

### Answered by the responsible person on 2026-11-27, as recommended

1. **The setting.**
   - (a) `fit-margin`, a whole percentage, 0 to 50, 10 by default, with 0 turning it off. It is a provider setting of `runpod-pod` and `salad-pod`, at the top level or in a profile, like `pod-reuse`.
   - (b) A pool-wide setting.

   **Recommendation: (a).** A profile on Salad may want more than one on Runpod's Secure Cloud. **Answer (2026-11-27): as recommended.**
2. **Which cached fits it applies to.**
   - (a) Only to a fit bounded by memory: one below the model's own context. A fit at the model's own context, like the Ollama pods' 262144, starts as it is.
   - (b) To every cached fit.

   **Recommendation: (a).** A fit at the model's own context is not near the memory's edge, so reducing it would lose context for nothing. The cache then records the model's own context with the fit, which vLLM's cached start does not tell (it reads "the model's own context stays unknown"). **Answer (2026-11-27): as recommended.**
3. **Where it applies.**
   - (a) In `open-key`, which gives the pod a reduced `CODEMAN_FIT`: ⌊cached × (1 − margin) ÷ 1024⌋ × 1024, never below the floor of 64000. Ollama then searches from it, in multiples of 4096, as it does today.
   - (b) In the pod's gateway.

   **Recommendation: (a).** The pod images stay as they are, and `open-key` logs the margin it applied. **Answer (2026-11-27): as recommended.**
4. **Fresh searches.** Options: (a) the margin applies only to cached fits; (b) a fresh search also serves the margin below what it found. **Recommendation: (a).** A fresh search measures the host it runs on. **Answer (2026-11-27): as recommended.**
5. **The pod's hash.** The margin changes the context a cached start serves. Options: (a) part of the pod settings' hash when it is not the default, as `hosts` is, so pods with different margins are not shared; (b) not part of it. **Recommendation: (a).** **Answer (2026-11-27): as recommended.**

## Steps

1. **The cache's record.** Failing tests in `src/inference/selfhosted.test.ts`: a search records the model's own context with the fit, and a vLLM search that started from the cache, which does not tell it, keeps the one the record had. Then `#reportVllm` (`#reportFit` already records Ollama's), and `docs/backend/data-layout.md`. Done when the tests pass.
   - **Done on 2026-11-27,** in `a23660c`. `#reportVllm` keeps the record's `modelContextLength` when the gateway's report has none, which only a vLLM search that started from the cache lacks; a record without it gives none. The test gateways (`FakeGateways.adjustFit` in `src/testing/fake-gpu.ts`) can now report such a search. `docs/backend/data-layout.md` says where each engine's model context comes from.
2. **The setting.** Failing tests in `src/settings.test.ts` for decision 1: default, bounds, 0, the providers that accept it, and where it may be set. Then `src/settings.ts`, the pod hash of decision 5, and `templates/settings.yml`. Done when the tests pass.
   - **Done on 2026-11-27,** in `2f0a695`. `fit-margin` is a provider setting of `runpod-pod` and `salad-pod` (`src/inference/providers.ts`), with the default `DEFAULT_FIT_MARGIN`, 10, which the provider's defaults fill. It is the first numeric provider setting: `ProviderSettings` types it as a number, and `ProviderSetting.default` takes a number. Its bounds and 0 are those of `LIMIT_BOUNDS` and `ZERO_MEANS`, as `budget-reserve`'s. The inference choice carries it as `fitMargin` only when it is not the default, and checks it; `podSettingsKey` hashes it only then (decision 5). The batch key does too, as it does `hosts` and `priority`, so that the runs of one batch share one pod's settings. `templates/settings.yml` gains commented lines only, so the template version stays.
3. **The margin.** Failing tests for decisions 2 to 4: a bounded vLLM fit of 131200 with a 10% margin gives 117760; an Ollama fit at the model's own context is unchanged; a margin that would go below 64000 stops at it. An older record without the model's own context counts as bounded. Then `#cachedContext` (vLLM) and `#cachedFit` (Ollama). Done when the tests pass.
   - **Done on 2026-11-27,** in `2f0a695`. `marginContext` in `src/inference/selfhosted.ts` computes it, and both readers apply it through `#withMargin`. The existing tests of the cache now expect the reduced context: Ollama's 65536 starts at the floor, 64000, and vLLM's 131072 at 117760. A test in `src/inference/index.test.ts` checks that a choice's `fitMargin` reaches the pod.
4. **Logs.** `open-key` says, for example: "The cache of fits gives these settings a context of 131200 tokens; with the margin of 10% (`fit-margin`), the pod starts with 117760." Done when tested.
   - **Done on 2026-11-27,** in `2f0a695`. The log adds ", the floor" when the floor stops the margin, and says "…, the model's own: the pod starts with it." when the cached context is the model's own. Otherwise, with the margin off or at the floor already, it reads as before.
5. **Docs.** `docs/settings/pod-engines.md` (the cache of fits), `docs/settings/vllm.md` and `docs/settings/ollama.md` (memory), `docs/settings/providers.md` and `docs/settings/reference.md`. Done when `npm run check` passes.
   - **Done on 2026-11-27,** in `2f0a695`. `docs/settings/pod-engines.md` gains "The margin", which the other pages link to. Also updated: `docs/backend/data-layout.md`, `docs/inference/pods.md`, `docs/glossary.md`, `docs/settings/provider-settings-across-layers.md`, and an entry in `docs/installation/upgrading.md`, since cached pods now start with a smaller context by default, whose commits the next commit fills in.
6. **Check on real pods.** The responsible person starts two Salad vLLM pods of the same settings. Done when the second serves from the cache in one start.
   - **Left to the responsible person.** It needs paid pods. No e2e scenario starts a pod from the cache of fits, so the suite does not cover the margin; the unit tests do, with the gateways' fakes.
   - **E2E (2026-11-28).** The `pods` selection failed on `parallel/vllm-two-seats`, for a cause outside this plan. Its plan rounds reached 5994 tokens of usage in November, against OpenCode's compaction at 6144 (8192 less the output's 2048). The plan prompt has since grown by about 150 tokens, with the output's targets, the temporary directories and the clock, so OpenCode compacted, and the compaction's request matched no step. The scenario's rounds now report a fixed usage.

## Out of scope

- Changing the fit search, the floor or the restarts.
- Measuring each host's free memory before choosing a context.
- Salad's start times, which the image download dominates.
