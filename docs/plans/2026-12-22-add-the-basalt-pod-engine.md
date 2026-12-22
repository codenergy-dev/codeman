---
status: pending
created_at: 2026-12-22T16:04:10-03:00
updated_at: 2026-12-22T16:04:10-03:00
commit: 8313947
---

# Add the Basalt pod engine

## Goal

Pods on Blackwell GPUs can serve the [reference models](2026-12-22-benchmark-open-models-on-reference-gpus.md#the-reference-models) with Basalt, a third engine beside Ollama and vLLM, including on 16 GB GPUs, where it keeps part of the model in the host's memory.

## Context

### What Basalt is

As its README, `docs/platforms.md`, `docs/api.md` and `docs/models/index.md` said on `main` on 2026-12-22 ([jesdga95/basalt](https://github.com/jesdga95/basalt)). Step 1 records these pages at the pinned tag.

- **An inference engine** in C++ and CUDA, for NVIDIA Blackwell only: compute capability 12.0 on Linux x86-64 with AVX2, and 12.1 on Arm64. It needs an NVIDIA driver of the R580 branch or newer, and CUDA 13's cuBLAS at run time.
- **Models in its own format.** A model is one `.basalt` file, a "pack". The packs of the reference models are on Hugging Face accounts of the author's (`jesdga/Inkling-2-Mini-Basalt`, `jesdga/Qwen4-35B-A3B-Basalt`, `jesdga/Muse-Glimmer-1.5-Basalt`), quantized from the vendors' checkpoints. Smaller "STQ" packs aim at 6 to 24 GB GPUs for Qwen4, and 12 to 24 GB for Muse Glimmer.
- **The host's memory.** A mixture-of-experts model's experts that do not fit in VRAM run from system RAM.
- **A server** with OpenAI's and Anthropic's APIs, `/health` with a `loaded` field, Prometheus `/metrics`, and controls such as `/sleep` and `/wake`.
- **Tool calls** in each reference model's own syntax.
- **Parallel requests:** up to 64 slots for Qwen4 and Muse Glimmer (`--max-running`, 1 by default); not measured for Inkling 2 Mini.
- **Context:** 8192 tokens by default; `--max-context` sets it, up to 1M for the reference models. K/V cache types by `--kv`, such as `int8`.

### Preliminary audit

Done for this plan on 2026-12-22, from GitHub's API and the repository. Step 2 completes it, as [dependencies](../development/dependencies.md) requires.

| Item | Finding |
| --- | --- |
| License | MIT. Adapted code from Strata (MIT), Infernix (Apache-2.0), llama.cpp (MIT) and NInfer (Apache-2.0), listed in `THIRD_PARTY_LICENSES` |
| Age and pace | Created 2026-10-06. Five releases from 2026-12-09 to 2026-12-19; v0.10.0 is the latest |
| Maintainers | One main author, about 3,800 commits; the next contributor has about 560 |
| Community | About 9,400 stars, 1,600 forks and 650 open issues |
| Distribution | Release archives per platform, about 103 MB for linux-x64. Since v0.8.0, `release.json` lists each archive's SHA-256 and the CUDA it was built with, and `release.json.minisig` signs it. No published container image: a `Dockerfile` on NVIDIA's `nvidia/cuda` images |
| Run-time dependencies | A Python 3.12 to 3.14 environment from `uv.lock`: 19 packages, test tools included (`pytest`). CUDA 13's cuBLAS |
| Advisories | None in GitHub's advisory database. Not on OSV.dev: Basalt is neither a PyPI nor a Go package |
| Models | Packs re-quantized by the author or the community, a supply chain separate from the vendors' checkpoints |

### Where Codeman's rules and Basalt meet

| Codeman's rule | Basalt |
| --- | --- |
| A pod starts from the engine's official image, pinned by digest, with the bootstrap as its command ([pod images](../settings/pod-engines.md#pod-images)) | No official image |
| The [release policy](../security/release-policy.md): at least 7 days old, advisories from OSV.dev | Releases every 1 to 3 days; not on OSV.dev |
| The model and its K/V cache wholly on the GPU ([context and the GPU](../settings/pod-engines.md#context-and-the-gpu)) | Experts in the host's memory are the point |
| The suite runs each engine on the CPU ([the e2e suite](../development/e2e/suite.md#what-it-covers)) | Blackwell GPUs only |
| Salad's hosts' CUDA is undocumented ([on Salad](../development/e2e/suite.md#on-salad)) | Needs a driver of R580 or newer. The 16 GB GPUs may be rentable only on Salad |
| `engine` is `ollama` or `vllm` | A new value, and a new block: a change to the settings, a public interface |

## Decisions

1. **How far, and in what order.**
   - **Options:**
     - (a) **Users' engine at once:** `engine: basalt` in the settings.
     - (b) **In two phases:** first the pod check and the benchmark only, with no setting for users; then `engine: basalt`, once the benchmark shows it serves Codeman's agent.
     - (c) **Wait** until Basalt's releases slow down, or the project is older.
   - **Recommendation:** (b). The settings change only once the engine has proven itself; the audit and the pod's path are needed either way.
   - **Answer:** open.
2. **How a pod gets Basalt.**
   - **Options:**
     - (a) **NVIDIA's official `nvidia/cuda` runtime image, pinned by digest,** with the bootstrap installing Basalt: the archive, checked against the SHA-256 the catalog pins and against `release.json`'s minisign signature; then its Python environment from `uv.lock`, by hash, as the generators install theirs ([the generator server](../inference/generator-server.md)).
     - (b) **An image Codeman builds** from Basalt's `Dockerfile` and publishes. Codeman stopped publishing images ([the plan](2026-10-30-start-pods-from-official-engine-images.md)).
   - **Recommendation:** (a). It keeps the rule of official images and the bootstrap.
   - **Answer:** open.
3. **The release policy for Basalt.**
   - **Options:**
     - (a) **The same rules, with other sources:** at least 7 days old, from the GitHub release's date; advisories from GitHub's advisory database for the repository; the signature required, not only recorded; the Python packages' advisories from OSV.dev (PyPI), and the CUDA image scanned when pinned.
     - (b) **An exception** for Basalt.
   - **Recommendation:** (a). Releases this frequent leave the pin behind the latest by a week or more, which the policy intends.
   - **Answer:** open.
4. **The model packs.**
   - **Options:**
     - (a) **Any public pack on Hugging Face,** named by repository and file, pinned by commit and SHA-256 in the pod's settings, as vLLM takes any public model.
     - (b) **Only packs the catalog lists,** each audited.
   - **Recommendation:** (b) in phase 1, the reference packs only; (a) for users in phase 2, with a warning that packs are third parties' quantizations.
   - **Answer:** open.
5. **The fit.**
   - **Options:**
     - (a) **The 64000-token floor, with experts allowed in the host's memory:** the gateway searches `--max-context` and `--kv` as for the other engines, reads where Basalt placed the model, and the pod asks for the host memory that part needs, with a margin ([ask host memory](2026-12-17-ask-host-memory-for-every-pod.md)).
     - (b) **Wholly on the GPU,** as for the other engines.
   - **Recommendation:** (a). Without it, Basalt adds nothing on 16 GB.
   - **Answer:** open.
6. **The suite's coverage.**
   - **Options:**
     - (a) **A fake Basalt** in the suite, which speaks Basalt's routes from its OpenAPI document; the real engine only in the pod check and the benchmark.
     - (b) **None** in the suite.
   - **Recommendation:** (a): the gateway's and `open-key`'s paths for Basalt stay tested on every run of the suite.
   - **Answer:** open.
7. **Salad.**
   - **Options:**
     - (a) **Runpod only** at first.
     - (b) **Runpod and Salad,** with the bootstrap checking the driver and ending the pod as the host's fault when it is older than R580.
   - **Recommendation:** (b), if step 2 of the [benchmark plan](2026-12-22-benchmark-open-models-on-reference-gpus.md#steps) finds the 16 GB GPUs only on Salad; otherwise (a).
   - **Answer:** open.

## Steps

1. **The third parties' pages.** Basalt's README, install, platforms, API, configuration, models and each reference model's guide, `LICENSE`, `THIRD_PARTY_LICENSES` and `release.json`, at the pinned tag; minisign's verification; the `nvidia/cuda` image's page; each reference pack's card. Done when the pages are in `docs/web/` and `npm test` passes.
2. **The full audit,** recorded in the [audit log](../development/dependencies.md#audit-log): what runs on the pod and what it reaches at start (updates, telemetry, CDNs), its Python packages, the CUDA image's scan, the minisign key's origin. Done when the maintainer has answered decision 1 with it.
3. **The pin.** A catalog entry for Basalt: the archive's URL and SHA-256, the minisign key, the release's date, and the CUDA image's digest; the release policy's sources (decision 3). Done when tests compare the entry with its recorded pages, as for the other engines.
4. **The gateway.** It installs and starts `basalt serve` with a config from the pod's settings, waits for `loaded`, fits the context (decision 5), sets the parallel requests with `--max-running`, and reports the fit and where the model went. Done when unit tests cover a fit, an unfit model and a driver that is too old.
5. **`open-key`.** Basalt's estimate before the pod, the host memory it asks, the release policy, and the CUDA host it needs. Done when unit tests cover each refusal.
6. **The fake Basalt and its scenarios** (decision 6). Done when the suite's scenarios for a Basalt pod pass.
7. **The pod check's `basalt` check,** with a reference pack. Done when a dispatch by the maintainer passes, on Runpod and, by decision 7, on Salad.
8. **The benchmark's row.** Done when the benchmark's matrix lists Basalt, with expectations, and a dispatch matches them.
9. **The settings, in phase 2:** `engine: basalt`, a `basalt:` block and its errors. Done when the settings' tests and the docs cover them, and the maintainer has approved the interface.
10. **The docs.** A `docs/settings/basalt.md`; Basalt in [pod engines](../settings/pod-engines.md), the [release policy](../security/release-policy.md), [dependencies](../development/dependencies.md) and [upgrading](../installation/upgrading.md). Done when the links check passes.

## Out of scope

- Generators beside a Basalt pod.
- Basalt's multi-GPU modes (`--gpu-mode peer` and `split`), Windows and Arm64.
- Basalt's web UI, video input and Anthropic's API.
- Converting packs ourselves, or hosting weights.
