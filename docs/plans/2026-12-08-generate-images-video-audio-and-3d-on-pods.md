---
status: pending
created_at: 2026-12-08T10:00:00-03:00
updated_at: 2026-12-08T10:00:00-03:00
commit: b9a090c
---

# Generate images, video, audio and 3D on pods

## Goal

The agent of a stage can generate images, video, speech, music and 3D meshes with generator models that run on the same pod as its language model. The agent refines the prompts and calls each generator as a tool; the results land in its work tree as files. Codeman publishes a stage for each modality, and any other stage gets the same tools when the settings serve it a generator.

## Context

### Where it comes from

- The [investigation of multi-service pods](2026-10-30-investigate-multi-service-pods.md) proved a supervisor of several services on CPU, resolving outside and verifying inside the pod, and Python from `python-build-standalone` with hashed wheels ([E2 to E4](2026-10-30-investigate-multi-service-pods.md#findings)). Its decisions 1 (the supervisor lives in the pod), 2 (coexist or swap by the fit), 4 (an adapter per engine family), 6 (resolve outside, verify inside) and 7 (the primary engine is the pod's image) stand. Its decision 3 (superset matching) is replaced by decision 5 below.
- [Part 1](2026-10-30-start-pods-from-official-engine-images.md) gave pods official images, the bootstrap and the [release policy](../security/release-policy.md).
- Since then, `main` gained what this plan builds on:
  - [stage instructions](../tasks/stage-instructions.md): new stages with their own contracts, and `stages` conditions that take any name;
  - the [team chat](../tasks/teams.md#the-chat): a dependency-free MCP server outside the jail, reached through a bind-mounted Unix socket;
  - the [split of a pod's cost by its requests](2026-12-04-count-a-pods-cost-by-its-requests.md), with the gateway's [queue](../inference/self-hosted.md#the-queue);
  - the [preview](../tasks/preview.md) and [design](../tasks/stages.md) stages, which draw images with HTML, SVG and the browser today.
- The previous draft of this plan, "Serve several models in one pod", left generators to a later part. The maintainer made them the goal on 2026-12-08.

### Answered by the maintainer

On 2026-11-25 and 2026-12-08:

1. **Generators are tools, not agents.** The language agent of a stage writes and refines the prompts, calls the generator, and judges the result.
2. **Profiles have roles.** A profile whose model is a language model serves a stage's agent. A profile whose model is a generator serves that stage's tool of the model's kind. Both use the same conditions (`stages`, `min-stages`, …).
3. **`pod: <name>` groups profiles on one pod.** Profiles with the same name share one pod; they agree on provider, `gpu` and `hosts`, and the first in the list's order is the primary engine.
4. **A model's kind is inferred,** and declared only when it cannot be.
5. **Codeman publishes a stage per modality.** Other stages (preview, design, a repository's own) get the tools by the same rule.
6. **Every modality now:** image, video, audio and 3D, on one branch, with recent, high-quality models licensed MIT or Apache-2.0.
7. **How the work is done:** subagents take the steps in order on `features/multi-service-supervisor`. Docker on the maintainer's machine serves spot tests. At the end, the maintainer gets the parameters of the E2E workflow to run on GitHub, then opens the pull request.

### What the code has today

From a read of `main` at `2907f72`:

| Area | Today | Gap |
| --- | --- | --- |
| Settings | Profiles set `provider`, `model`, the provider's settings and conditions (`src/settings.ts`) | No `pod` key, no kind |
| Engines | `ollama` and `vllm` (`src/inference/engines.ts`) | No generator engine |
| Registry | A pod matches by equality of `podSettingsKey`, one model (`src/inference/registry.ts`, `src/inference/selfhosted.ts`) | One model per pod |
| Gateway | Chat, completions and models routes, one queue, one engine; may import only `node:` modules (`src/gateway/`) | No generator routes; Runpod's proxy cuts a request at 100 seconds |
| Agent's tools | One MCP server, the team chat, only in team jobs (`HarnessOptions.chat`) | No tool for single agents |
| Stages | Names match `^[a-z][a-z0-9-]{0,39}$` | `3d` is refused, as it is as a GitHub Actions job ID |
| Changes | `max-file-bytes` defaults to 1 MiB; a contract's `max-bytes` caps a run at 64 MiB | Video and meshes exceed 1 MiB |
| Salad | Each environment value holds at most 1,000 characters | A pod's manifest cannot travel as one variable |
| Python | Not used in production; `release-policy.ts` already checks PyPI on OSV | Everything for a Python engine |

### The models found

From the research recorded in `docs/web/` (`b9a090c`), each license read from the model's own repository at a pinned commit:

| Kind | Recommended | License | Size, GPU | Library | Alternative |
| --- | --- | --- | --- | --- | --- |
| Image | [FLUX.2 \[klein\] 4B](../web/hugging-face/black-forest-labs-flux-2-klein-4b-at-e7b7dc2.md): text-to-image and editing | Apache-2.0 | About 16 GB of weights; about 13 GB of GPU memory, with CPU offload | diffusers `Flux2KleinPipeline` ([FLUX.2](../web/diffusers/flux2.md)) | [Z-Image-Turbo](../web/hugging-face/tongyi-mai-z-image-turbo-at-f332072.md), text-to-image only |
| Video | [Wan2.2 TI2V-5B](../web/hugging-face/wan-ai-wan2-2-ti2v-5b-diffusers-at-b8fff73.md): text- and image-to-video, 720p at 24 fps | Apache-2.0 | 34 GB download; at least 24 GB with offload; a 5-second clip in under 9 minutes on a consumer GPU | diffusers `WanPipeline` ([Wan](../web/diffusers/wan.md)) | [Kandinsky 5.0 T2V Lite](../web/hugging-face/kandinskylab-kandinsky-5-0-t2v-lite-sft-5s-diffusers-at-c792ccc.md), MIT |
| Speech | [Qwen3-TTS 1.7B CustomVoice](../web/hugging-face/qwen-qwen3-tts-12hz-1-7b-customvoice-at-0c0e305.md): 10 languages, preset voices | Apache-2.0 | 4.5 GB | [`qwen-tts` 0.1.1](../web/pypi/qwen-tts-0-1-1.md), which pins `transformers==4.57.3` | [VoxCPM2](../web/hugging-face/openbmb-voxcpm2-at-7936080.md), Apache-2.0 |
| Music | [ACE-Step 1.5 XL turbo](../web/hugging-face/ace-music-acestep-v15-xl-turbo-diffusers-at-200ba99.md) | MIT | 11 GB; under 4 GB offloaded | diffusers `AceStepPipeline` ([ACE-Step](../web/diffusers/ace-step-1-5.md)) | None permissive and recent |
| 3D | [TripoSG](../web/hugging-face/vast-ai-triposg-at-2c1c516.md): image-to-mesh, geometry only | MIT | 7.9 GB; at least 8 GB | Its own code, not on PyPI ([requirements](../web/vast-ai-research/triposg-requirements-txt-at-fc5c409.md)) | None permissive end to end |

Rejected for their licenses, each with its page: [Qwen-Image 2.1](../web/hugging-face/qwen-qwen-image-2-1-at-d26bb61.md) and [FLUX 3 klein](../web/hugging-face/black-forest-labs-flux-3-image-klein-at-3b767ff.md) (non-commercial or capped by revenue), [LTX-2.5](../web/hugging-face/lightricks-ltx-2-5-diffusers-at-6c8059a.md) (community license), [HunyuanVideo 1.5](../web/hugging-face/tencent-hunyuanvideo-1-5-at-9b49404.md) and [Hunyuan3D 2.1](../web/hugging-face/tencent-hunyuan3d-2-1-at-0b94677.md) (exclude the EU, the UK and South Korea), [TRELLIS.2](../web/hugging-face/microsoft-trellis-2-4b-at-af44b45.md) (MIT itself, but needs [DINOv3](../web/hugging-face/facebook-dinov3-vitl16-pretrain-lvd1689m-at-ea8dc28.md), [RMBG-2.0](../web/hugging-face/briaai-rmbg-2-0-at-6a88d6a.md) and [nvdiffrast](../web/nvlabs/nvdiffrast-license-txt-at-253ac4f.md), none permissive).

TripoSG's own code imports [`diso`](../web/sarahweiii/diso-license-at-9792ad9.md) (CC BY-NC) when it loads, downloads RMBG-1.4 (non-commercial) to remove backgrounds, and uses `pymeshlab` (GPL-3) ([inference utilities](../web/vast-ai-research/triposg-triposg-inference-utils-py-at-fc5c409.md)). Decision 1 says how to avoid all three.

## Decisions

Answers to these are needed before step 2. Each recommendation is the one this plan's steps assume.

1. **The models.** A dependency decision.
   - **Options:**
     - (a) The recommended column above. TripoSG runs with Codeman's own patches: marching cubes from `scikit-image` (BSD) instead of `diso`, backgrounds removed with BiRefNet (MIT) or images required to have an alpha channel, no `pymeshlab`, and GLB written with `trimesh` (MIT). Its meshes have no texture.
     - (b) (a) without 3D: the `model-3d` stage waits for a permissive model with textures.
     - (c) The alternatives column, where a modality has one.
   - **Recommendation:** (a). Each model fits a 24 GB GPU alone, and the 3D patches touch only the loading and export paths.
2. **The engines.** A dependency decision.
   - **Options:**
     - (a) **Codeman's own generator server**, a small Python program on the standard library's HTTP server, one process per family:
       - diffusers 0.43.0 for image, video and music ([PyPI](../web/pypi/diffusers-0-43-0.md));
       - `qwen-tts` in its own virtual environment, for its `transformers` pin;
       - TripoSG in its own virtual environment.

       Python comes from `python-build-standalone`. Wheels are installed with `pip --require-hashes` from a lock that `open-key` resolves under the release policy: the whole tree's minimum age and OSV for PyPI. Torch's CUDA wheels come from `download.pytorch.org`, a new external service: several GB, without attestations.
     - (b) **vLLM-Omni's official image as the primary** ([image](../web/docker-hub/vllm-vllm-omni-v0-34-0.md), [models](../web/vllm-omni/vllm-omni-docs-models-supported-models-md-at-06a2882.md)). It serves image, video and speech, but needs a GPU, so the CPU e2e suite cannot run it, and it has no 3D.
     - (c) **SGLang's diffusion serving** ([README](../web/sglang/sglang-python-sglang-multimodal-gen-readme-md-at-168f85b.md)): a very large pinned tree, no speech, and only Hunyuan3D for 3D.
   - **Recommendation:** (a). It keeps the pod's image as today's, runs on CPU for the e2e suite, and covers 3D.
   - **Cost:** a pod downloads Python, torch and the weights at start. About 10 to 20 minutes and 60 GB of disk for every modality on one pod; a group downloads only the generators it serves.
3. **How a model's kind is known.** Kinds: `text`, `image`, `video`, `speech`, `music`, `3d`.
   - **Options:**
     - (a) **Inferred, in this order:**
       1. Ollama's `/api/show` `capabilities` ([capabilities](../web/ollama/types-model-capability-go-at-v0-40-10.md));
       2. the Hub's `diffusers:<Class>` tag, mapped by a table of Codeman's;
       3. `pipeline_tag` ([the Hub's tasks](../web/hugging-face/huggingface-js-packages-tasks-src-pipelines-ts-at-9e6a8fa.md));
       4. `config.json`'s `architectures`.

       When none says, a `kind` key in the profile is required, and the run stops with an error that says so.
     - (b) `kind` is always declared.
   - **Recommendation:** (a). `pipeline_tag` is sometimes misleading (FLUX.2 klein says `image-to-image`), so the class table comes before it.
4. **The settings' shape.** A public interface change.
   - **Options:**
     - (a) A profile key `pod: <name>`. A generator profile in a group inherits the group's provider, `gpu` and `hosts`. A generator profile outside any group is a pod of its own. Generators run only on pods.
     - (b) (a), plus generators on OpenRouter and Serverless.
   - **Recommendation:** (a). OpenRouter's image models differ in API and billing, and can come in a later plan.
   - **Example:**

     ```yaml
     profiles:
       - name: director          # the agent of the media stages
         stages: [image, video, audio, model-3d, preview]
         provider: runpod-pod
         gpu: NVIDIA RTX 4090
         model: qwen3-coder:30b
         pod: studio
       - name: painter           # their image tool
         stages: [image, preview]
         model: black-forest-labs/FLUX.2-klein-4B
         pod: studio
     ```
5. **How a pod matches tasks.**
   - **Options:**
     - (a) One settings hash for the whole group's manifest: a pod matches only the same group.
     - (b) Superset matching, as the investigation decided.
   - **Recommendation:** (a). A group always starts the same pod, so a superset never arises, and the registry's query stays an equality. The pod's capacity is its agent seats, as today. A pod whose services must swap takes one task.
6. **Coexist or swap.**
   - Services coexist when the primary at its floor context and each generator's peak fit the GPU together. Each generator's peak comes from a table, filled by step 11's measurements.
   - Otherwise they swap: the primary unloads while a generator runs, and the generator unloads after its job.
     - Ollama unloads with `keep_alive: 0`.
     - vLLM uses sleep mode level 1, or stops and restarts, decided by the measurements ([sleep mode](../web/vllm/sleep-mode.md)).
   - If a generator does not fit even alone, `open-key` refuses the run before the pod is created.
   - **Recommendation:** this rule.
7. **Stage names.** A stage's name is also a job ID in the pipeline, which must start with a letter.
   - **Options:**
     - (a) `image`, `video`, `audio` and `model-3d`; the kind stays `3d`.
     - (b) `mesh` for 3D.
   - **Recommendation:** (a).
8. **The tool.**
   - An MCP server outside the jail, one per agent job, modeled on [the chat](../tasks/teams.md#the-chat). `HarnessOptions.chat` becomes a list, so a team agent has both.
   - It holds the run token, which never enters the jail.
   - It submits a job to a new gateway route, authorized by the run token, and polls it, since Runpod's proxy cuts a request at 100 seconds.
   - Each job is a request of the gateway, so the [split by requests](../inference/pods.md#splitting) prices it as today.
   - It writes the result into the work tree as the agent, only under the stage's `changes`, and returns the path and the file's metadata, never the media.
   - Its tools are `generate_image`, `edit_image`, `generate_video` (from text or an image), `generate_speech`, `generate_music` and `generate_3d`.
   - Each tool caps its call: resolution, seconds, steps.
   - **Recommendation:** this design. A tool appears only when a generator profile of its kind serves the stage.
9. **File sizes.**
   - **Options:**
     - (a) A new contract field, `max-file-bytes`, up to 64 MiB, which the media stages set. Outputs use compressed formats: WebP, MP4 (H.264), Opus or MP3, and GLB. The issue's preview links gain video, audio and 3D kinds.
     - (b) Each repository raises its own `max-file-bytes` setting.
   - **Recommendation:** (a). The limit then belongs to the stage that needs it.
10. **Measurements and the pod check.** A CI change, and money.
    - `e2e/live` gains a `generate` check per kind (image, video, speech, music, 3D), and measures swaps: wake and load times, and the peak memory of each generator.
    - A video check takes about 10 to 15 minutes on a 24 GB GPU, plus a 35 GB download.
    - **Recommendation:** keep the US$ 1 cap per dispatch, and raise it only if a check cannot fit, with the maintainer's approval. Checks run only when the maintainer dispatches them.
11. **The CPU e2e suite.** A CI change.
    - **Options:**
      - (a) A new Docker profile `generators`, and a group of the same name in the workflow's matrix. The real generator server runs on CPU with tiny checkpoints:
        - [tiny FLUX.2 klein](../web/hugging-face/optimum-intel-internal-testing-tiny-random-flux-2-klein-at-98b78e8.md);
        - [tiny Wan](../web/hugging-face/erland-tiny-wan2-1-t2v-debug-at-f7f0c24.md);
        - [tiny Qwen3-TTS](../web/hugging-face/optimum-intel-internal-testing-tiny-random-qwen3-tts-customvoice-at-f4d8afa.md).

        A fake generator stands for music and 3D, which have no tiny checkpoint or no CPU path.
      - (b) A fake generator for every kind.
    - **Recommendation:** (a). The real server, its downloads and its checks then run in every suite.

### Changes that need approval

| Change | Kind | Decision |
| --- | --- | --- |
| `pod`, `kind` and generator profiles in the settings | Public interface | 3, 4 |
| A pod's manifest in the registry, and the generators' resolution | Storage schema, additive | 2, 5 |
| `max-file-bytes` in a stage's contract | Public interface | 9 |
| New stages `image`, `video`, `audio`, `model-3d` and their labels | Public interface | 7 |
| diffusers, torch, transformers, `qwen-tts`, TripoSG's code, `scikit-image`, `trimesh`, BiRefNet, `python-build-standalone` | Dependencies, on pods | 1, 2 |
| `download.pytorch.org` | New external service | 2 |
| The `generators` profile and matrix group | CI | 11 |
| The `generate` pod check, and its cost | CI, money | 10 |

## Steps

Steps start once decisions 1 to 5 and 7 to 11 are answered; decision 6's vLLM mode is answered at step 11. Each step is committed on `features/multi-service-supervisor`, with lint, types and unit tests passing, and `dist/` rebuilt when `src/` changes. The e2e suite and the pod check run only when the maintainer decides.

1. **The remaining sources** in `docs/web/`: BiRefNet, `scikit-image`'s marching cubes, `trimesh`'s GLB export, PyTorch's wheel index, `python-build-standalone`'s latest release, and diffusers' Wan image-to-video. Done when the web documentation's tests pass.
2. **The audit:** one row per dependency in [dependencies](../development/dependencies.md#audit-log), with version, license, maintainers, install scripts and transitive tree; the 3D patches listed. Done when the maintainer has read it.
3. **Settings and kinds** (decisions 3 and 4):
   - `pod` and `kind` keys, the group's checks and errors;
   - the inference of kinds, with its class table;
   - resolving, for a stage, its agent profile and its tool profiles.

   Done when unit tests cover each error, each inference path and a group's resolution.
4. **The group's pod** (decision 5): the manifest of services, one settings hash for the group, and the swap rule's capacity of one task. Done when registry and pod tests cover a group, its hash and a swapping pod.
5. **The generators' resolution** in `open-key`:
   - Python, the wheel lock of each family and the weights, by URL and SHA-256;
   - the release policy over the whole tree: minimum age, and OSV for PyPI.

   The manifest goes to the pod as a URL and a digest, within Salad's 1,000 characters per variable. Done when tests cover a lock that passes, one too young, one with an advisory, and a tampered digest.
6. **The pod's third stage:** the gateway downloads and checks Python, the wheels and the weights in the background, and serves the primary meanwhile. Done when gateway tests refuse a tampered file, and the pod still serves its primary.
7. **The generator server,** in Python, with an adapter per family: diffusers (image, edit, video, music), Qwen3-TTS, and TripoSG with its patches. Jobs are submitted and polled, and outputs are encoded in the formats of decision 9. Done when it generates on CPU with the tiny checkpoints in Docker, and its tests pass.
8. **The supervisor** in the gateway:
   - routes for jobs, under the run token;
   - a queue per service;
   - loading on demand, and coexisting or swapping by decision 6;
   - each job a request in the cost split.

   Done when gateway tests cover a job, a swap, a refused token and the split.
9. **The tool:** the MCP server and its bridge, `HarnessOptions` with several MCP servers, and files written as the agent under the stage's `changes`. Done when tests cover each tool, a path outside `changes`, a team agent with both servers, and a token that never reaches the jail.
10. **The stages:**
    - `stages/image.md`, `video.md`, `audio.md` and `model-3d.md`;
    - `max-file-bytes` in the contract;
    - the preview's link kinds;
    - the tools offered to preview and design when served.

    Done when tests cover the contracts, the limits and the links.
11. **The pod check** (decision 10): the `generate` check per kind, and the swap measurements. Done when unit tests cover it with the fake provider. The maintainer's dispatch records the measurements here, answers decision 6's vLLM mode, and fills the table of generators' peaks.
12. **The CPU e2e suite** (decision 11): the `generators` profile, its seed, its pod image and allowlist, and the workflow's matrix. Scenarios:
    - an image stage that generates and edits;
    - a video from an image;
    - speech and music;
    - a mesh;
    - a group that swaps.

    Done when the scenarios pass locally, when the maintainer has them run.
13. **The docs:**
    - [profiles](../settings/profiles.md), [providers](../settings/providers.md), [pod engines](../settings/pod-engines.md) and [reference](../settings/reference.md);
    - [pods](../inference/pods.md) and [self-hosted](../inference/self-hosted.md);
    - [stages](../tasks/stages.md), [stage instructions](../tasks/stage-instructions.md), [preview](../tasks/preview.md) and [teams](../tasks/teams.md);
    - a page per new stage;
    - [changes](../runs/changes.md), the [release policy](../security/release-policy.md), the [security overview](../security/overview.md), the [data layout](../backend/data-layout.md), the [glossary](../glossary.md) and [upgrading](../installation/upgrading.md);
    - the e2e pages, and [docs/README.md](../README.md).

    Done when the docs tests pass.
14. **Checks and handover:** `npm run check` passes and `dist/` is current. This plan lists the E2E workflow's parameters for the suite and the pod check, and the live test. Done when both are written here.

## Out of scope

- Generators on OpenRouter or Serverless.
- Textures for 3D meshes.
- Models outside decision 1's answer; settings that choose a generator's version.
- Several GPUs per pod.
- Splitting a pod's cost other than by requests.
- Sound effects, and audio kinds besides speech and music.
