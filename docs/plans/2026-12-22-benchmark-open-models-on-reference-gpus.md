---
status: pending
created_at: 2026-12-22T16:04:10-03:00
updated_at: 2026-12-22T16:04:10-03:00
commit: 8313947
---

# Benchmark open models on reference GPUs

## Goal

A workflow, started by hand, that proves on real pods which Codeman settings serve each reference model, on each reference GPU and engine, well enough for Codeman's agent; measures them; and publishes each successful run as a GitHub release with its results.

## Context

### The reference models

The open-weight models the community runs on affordable Blackwell GPUs, as read on 2026-12-22 from Ollama's registry (each manifest's config), Hugging Face's API and vLLM's `registry.py` at each tag. Step 1 records these sources in `docs/web/`.

| Model | Ollama tag: size, quantization | Ollama it requires (`requires`) | vLLM checkpoints | Architecture | First vLLM release that serves it | License (Hugging Face tag) |
| --- | --- | --- | --- | --- | --- | --- |
| Inkling 2 Mini (Thinking Machines; 26B, 5.4B active) | `inkling-2-mini:26b-a5b`: 19–20 GB, IQ4_NL | 0.40.18 | `thinkingmachines/Inkling-2-Mini` (BF16) | `Inkling2LoopForConditionalGeneration` | 0.35.0 | Apache-2.0 |
| Qwen4 35B-A3B (Alibaba) | `qwen4:35b-a3b`: 37 GB, Q4_K_M | 0.40.21 | `Qwen/Qwen4-35B-A3B-FP8`, `nvidia/Qwen4-35B-A3B-NVFP4` | `Qwen4MoeForConditionalGeneration` | None yet: only vLLM's `main` | Apache-2.0 |
| Muse Glimmer 1.5 (Meta; 30B) | `muse-glimmer-1.5:30b`: 19 GB, Q4_K_S | 0.40.25, published 2026-12-19 | `meta-models/Muse-Glimmer-1.5-30B-NVFP4` | `MuseGlimmerForConditionalGeneration` | 0.32.0 | Apache-2.0 |

- Ollama's `nvfp4` and `mlx` tags are MLX builds, for Apple machines: not for a CUDA pod.
- The licenses are Hugging Face's tags. Step 1 confirms each from the model's license file.

### The reference GPUs

| GPU | Memory | Runpod ID ([GPU types](../web/runpod/gpu-types.md), 2026-12-11) | Salad |
| --- | --- | --- | --- |
| RTX PRO 6000 Blackwell | 96 GB | `NVIDIA RTX PRO 6000 Blackwell Server Edition`, `… Workstation Edition` | Only on Salad Dedicated, which Codeman's adapter does not use |
| RTX 5090 | 32 GB | `NVIDIA GeForce RTX 5090` | `RTX 5090 (32 GB)` |
| RTX 5070 Ti | 16 GB | Not listed | To confirm (step 2) |
| RTX 5060 Ti | 16 GB (an 8 GB model exists; this plan means the 16 GB one) | Not listed | To confirm (step 2) |

### What Codeman serves today

- **Pinned engines.** Ollama 0.40.10 and vLLM 0.32.0 ([pod engines](../settings/pod-engines.md#choosing-an-engine)). Of the six model–engine pairs, only Muse Glimmer on vLLM runs on them.
- **Wholly on the GPU.** A pod serves the model and its K/V cache wholly on the GPU, with at least the 64000-token floor ([context and the GPU](../settings/pod-engines.md#context-and-the-gpu), [Ollama](../settings/ollama.md#wholly-on-the-gpu)). No 4-bit build of these models fits 16 GB, so no Ollama or vLLM pod serves them on the 5070 Ti or the 5060 Ti. Qwen4's 37 GB Ollama build does not fit the 5090 either.
- **Refused for free.** `open-key` estimates the fit of both engines before it creates a pod, and refuses one that cannot fit, at no cost.

Expected cells once the engines are upgraded (decision 3), before any measure:

| | PRO 6000, 96 GB | 5090, 32 GB | 5070 Ti and 5060 Ti, 16 GB |
| --- | --- | --- | --- |
| Inkling 2 Mini, Ollama | Serves | Serves, if 64000 tokens fit beside 20 GB | Unfit |
| Inkling 2 Mini, vLLM (BF16, about 52 GB) | Serves | Unfit | Unfit |
| Qwen4, Ollama | Serves | Unfit | Unfit |
| Qwen4, vLLM | Unsupported: no release | Unsupported | Unsupported |
| Muse Glimmer 1.5, Ollama | Serves | Serves, if 64000 tokens fit | Unfit |
| Muse Glimmer 1.5, vLLM (NVFP4) | Serves | Serves, if 64000 tokens fit | Unfit |

The 16 GB GPUs need an engine that keeps part of the model in the host's memory: Basalt, in [its own plan](2026-12-22-add-the-basalt-pod-engine.md).

### What exists to build on

The pod check ([`e2e/live/check.ts`](../../e2e/live/check.ts), [the pod check](../development/e2e/suite.md#the-pod-check)) already starts pods through Codeman's own path, chooses a GPU under a cost cap, keeps and scrubs each pod's log, cleans up by tag, and prints only allowlisted values. It checks 0.5B models for pass or fail, caps a run at 5 USD, keeps its artifacts 1 day, and measures neither throughput nor the agent.

### Constraints

- **No releases yet.** Codeman has no tags or packages: every commit of `main` is a version ([releasing](../development/guide.md#releasing)). These would be the repository's first releases, and a tag that starts with `v` may read as a Codeman version.
- **Release assets are permanent and public.** The pods' logs are artifacts kept 1 day because a secret an engine prints, that neither side knows, would still show ([the pods' logs](../development/e2e/suite.md#the-pods-logs)).
- **Writing a release needs `contents: write`.** No workflow of the repository has it today.
- **GitHub cannot rename an environment.** "Renaming" `E2E` means creating another, entering its secrets again, and deleting `E2E`.

### What "minimum configuration" means here

For each cell (model × engine × GPU), the smallest settings under which a pod serves at least the 64000-token floor and passes the agent checks: `provider`, `model`, `gpu`, `engine`, and only the engine keys needed, such as vLLM's `tool-call-parser`. Codeman's defaults come first. A key is added only when the defaults fail, with the reason recorded.

## Decisions

1. **Where the benchmark lives.**
   - **Options:**
     - (a) **A new `check` of `e2e.yml`,** beside `suite`, `pod` and `openrouter`.
     - (b) **A new workflow, `benchmark.yml`,** that reuses the pod check's modules.
   - **Recommendation:** (b). Its release job needs `contents: write`, which `e2e.yml` must never hold; it runs one job per GPU in parallel; and its output is a report, not a pass or fail.
   - **Answer:** open.
2. **The environment for the providers' keys.**
   - **Options:**
     - (a) **Keep `E2E`.**
     - (b) **Replace it with `Sandbox`,** for Codeman's internal testing and evaluation: the same secrets, variables and branch policy (`main`, `features/*`, `fixes/*`), used by `e2e.yml` and `benchmark.yml`; `E2E` deleted once both run.
     - (c) **A separate `Benchmark` environment,** limited to `main`.
   - **Recommendation:** (b). The maintainer creates it and enters the two secrets and two variables again on GitHub. Releases are gated by decision 7, not by the environment.
   - **Answer:** open.
3. **The engines' versions.** Today's pins serve one cell of six.
   - **Options:**
     - (a) **Upgrade first,** each by [pin a new engine version](../security/release-policy.md#pin-a-new-engine-version), in a plan of its own: Ollama to 0.40.25 or newer, not before 2026-12-26 (7 days old); vLLM to 0.35.0, for Inkling 2. Qwen4 on vLLM waits for a vLLM release.
     - (b) **Let the benchmark run unpinned releases,** given as an input.
   - **Recommendation:** (a). The benchmark measures what users run. Until then, its cells say `unsupported` and the version needed.
   - **Answer:** open.
4. **What a cell must pass.**
   - **Options:**
     - (a) **Serve, then tool-call probes** through the gateway.
     - (b) **(a), then one OpenCode task** on a fixture repository, with a check that needs no LLM, such as a failing test that must pass.
     - (c) **A whole Codeman task** through GitHub.
   - **Recommendation:** (b). It proves the agent works on the model, at a few minutes a cell; (c) needs a test repository, the App and the backend for each cell.
   - **Answer:** open.
5. **When a run succeeds, and so makes a release.**
   - **Options:**
     - (a) **Every cell that can run passes.**
     - (b) **Every cell has a verdict,** whatever it is.
     - (c) **Every cell matches its committed expectation** (`pass`, `unfit` or `unsupported`), and none ends `unavailable` or `infrastructure`.
   - **Recommendation:** (c). The expectations are the guarantee. A cell expected to pass that fails is a regression, and the run makes no release. One that passes unexpectedly succeeds, flagged for its expectation to be updated.
   - **Answer:** open.
6. **Which provider rents each GPU, and the 16 GB GPUs.**
   - **Options:**
     - (a) **Runpod for the PRO 6000 and the 5090, Salad for the 16 GB GPUs;** a GPU no provider offers gives `unavailable` cells, which no expectation can guarantee.
     - (b) **As (a), and emulate a missing 16 GB GPU** on a larger one by capping the engine's memory, labeled `emulated`.
   - **Recommendation:** (a). Emulation keeps neither the bandwidth nor the compute of the real card. Until Basalt, the 16 GB cells are refused before any pod, at no cost.
   - **Answer:** open.
7. **The release: tag, gate and assets.**
   - **Tag:** `vYYYY.MM.DD.HH.MM-benchmark`, in UTC, from the run's start. The request wrote `HH.SS`; minutes are assumed, since seconds without minutes would repeat.
   - **Gate:** only from `main`, only when the run succeeds (decision 5) and the dispatch's `release` input is true. Not marked as the latest release.
   - **Assets, options:**
     - (a) **Only allowlisted values:** `results.json`, `summary.md`, each passing cell's settings as YAML, and the check's printed lines. The pods' logs stay workflow artifacts, kept 1 day, linked from the release.
     - (b) **(a), and the pods' logs** as assets: permanent and public.
   - **Recommendation:** (a), for the reason in [constraints](#constraints).
   - **Answer:** open.
8. **The cost cap.** A full run, once the engines are upgraded, starts about 8 pods of about 30 minutes each: about 5 USD on the PRO 6000 and 1.5 USD on the 5090, at today's prices; the 16 GB cells cost nothing.
   - **Options:**
     - (a) **A `max-usd` input, 10 USD by default, 25 at most.**
     - (b) **The pod check's cap,** 5 USD at most.
   - **Recommendation:** (a). (b) cannot hold a full run.
   - **Answer:** open.
9. **Basalt.**
   - **Options:**
     - (a) **In this plan.**
     - (b) **In [its own plan](2026-12-22-add-the-basalt-pod-engine.md),** with the benchmark's engines in one table, so that Basalt becomes a row of it.
   - **Recommendation:** (b). Adding an engine changes the settings, the gateway, the release policy and the suite; the benchmark is useful before it.
   - **Answer:** open.

## Steps

1. **The third parties' pages.** Each model's manifest and small layers ([Ollama tool](../web/tools/ollama.md)); each checkpoint's card, `config.json` and license ([Hugging Face tool](../web/tools/hugging-face.md)); vLLM's `registry.py` at the pinned tags; GitHub's pages on creating a release and its assets, where missing. Done when the pages are in `docs/web/` and `npm test` passes.
2. **The GPUs available.** Salad's GPU classes for the 5070 Ti and the 5060 Ti, and Runpod's GPU types refreshed, both read without creating a pod. Done when recorded here, with decision 6 answered.
3. **The engines' upgrades** (decision 3), in their own plans. Done when pinned on `main`. Steps 4 to 11 do not wait for it.
4. **The environment** (decision 2). The maintainer creates it on GitHub; the code changes `e2e.yml`, [`e2e/workflow.test.ts`](../../e2e/workflow.test.ts) and the docs that name `E2E`. Done when a `pod` dispatch passes under it and the maintainer has deleted the old one.
5. **The pod check's parts, shared.** GPU choice, cost cap, cleanup by tag, masking and logs move out of `check.ts` into modules both use. The benchmark's pods carry their own organization tag, `codeman-benchmark`, and its jobs their own concurrency group, so neither sweeps the other's pods. Done when the pod check's tests pass unchanged, and new tests cover the separate tags.
6. **The matrix and its expectations.** One committed file lists each cell: its settings, its expected verdict, and the reason for an `unfit` or `unsupported` one. Verdicts that need no pod come first: `unsupported` when the pinned Ollama is older than the manifest's `requires`, or the architecture is missing from the pinned vLLM's registry (recorded in step 1); `unfit` from Codeman's own estimate. Done when unit tests cover each verdict without a pod.
7. **A cell's run.** Codeman's path creates the pod with the cell's settings, and records the fit (context, parallel requests, memory), the start's phases and the cost. Done when tests against the fake Runpod cover a pass, an unfit start and a lost pod.
8. **The probes.** Through the gateway, with the request shapes OpenCode sends: one tool call, parallel tool calls, a reply to a tool's result, reasoning kept apart from the answer, and a prompt near the served context. Then the time to the first token, decode tokens per second at 1 and at the parallel requests, and prefill tokens per second at 8k and 32k tokens. Done when tests against a fake gateway cover each probe's pass and failure.
9. **The agent task** (decision 4). OpenCode at the version Codeman pins, configured as Codeman's agent job configures it, on a fixture repository under `e2e/fixtures/` with a failing test. It passes when the test passes and only the allowed files changed; it records the time, turns and tokens. Done when it runs against the suite's scripted model.
10. **The report.** `results.json`, with a schema version, and `summary.md`: a verdict table per GPU, model and engine; each passing cell's minimum settings; the measures and costs; Codeman's commit, the engines' versions and the models' digests. Done when unit tests on fixtures pass and show only allowlisted values.
11. **The workflow.** `benchmark.yml`, by `workflow_dispatch` only, with inputs `models`, `engines`, `gpus`, `max-usd` and `release`.

    | Job | Holds | Does |
    | --- | --- | --- |
    | `plan` | No secret | Checks the inputs, gives each cell its verdict when it needs no pod, and the matrix |
    | One per GPU | The environment's key, only in the steps that call the provider | Runs its cells in turn, cleans up `if: always()`, uploads the pods' logs |
    | `report` | No secret | Joins the results, compares them with the expectations |
    | `release` | `contents: write`, no secret | From `main`, when the run succeeded and `release` is true: a draft release on the tag at the run's commit, its assets, then published |

    Actions pinned by full SHA. Done when workflow tests, in the style of `e2e/workflow.test.ts`, hold these rules.
12. **The first dispatch,** by the maintainer, on a branch, with `release=false`: Muse Glimmer on vLLM on the PRO 6000, the one cell today's pins serve. Done when its result is recorded here.
13. **The first release,** dispatched from `main` once the upgrades are pinned. Done when the release exists and the expectations match it.
14. **The docs.** A page on running and reading the benchmark under `docs/development/`; a page under `docs/settings/` with the minimum settings per GPU and model, from the expectations file, linking to the latest benchmark release; [`docs/README.md`](../README.md)'s index. Done when the links check passes.

## Out of scope

- Basalt, in [its own plan](2026-12-22-add-the-basalt-pod-engine.md).
- The models' quality beyond the agent task, such as coding benchmarks.
- Scheduled runs: the benchmark costs money, so only the maintainer starts it.
- Letting Ollama spill to the CPU: the rule that a model fits wholly on the GPU stays.
- `open-key` checking an Ollama model's `requires` for users: a plan of its own, if the benchmark shows it is needed.
- Serverless and OpenRouter.
