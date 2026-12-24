# The end-to-end suite

This page is for whoever changes Codeman and wants to see a [task](../../glossary.md#task) run from a labeled issue to its end on their machine. It says what the suite covers, how to run it, and how to read a failure. [Writing e2e scenarios](scenarios.md) and [the e2e fakes](fakes.md) go further.

## What it covers

Codeman's bundles of the [e2e build](../guide.md#the-e2e-build) run the jobs of the templates and of Codeman's workflows, one container per job, against local fakes of GitHub, OpenRouter, Runpod, Salad, Google, Hugging Face's Hub, OSV.dev and nodejs.org, and a mirror of the generators' downloads. The bugs it is for showed only on real repositories; the [plan](../../plans/2026-10-20-end-to-end-test-suite.md#context) lists them.

- **The workflows:** the job order, `if:` rules, matrices, the reusable workflows and the concurrency groups of runs and of jobs, read from `templates/codeman.yml` and the repository's `codeman-task.yml`, pinned to Codeman's repository on the fake, which holds Codeman's reusable workflows of the working tree (`select.yml`, `stage.yml`, `check.yml` and `team.yml`). Each job gets its own workflow's identity in `job.workflow_*` and in its OIDC token's `job_workflow_ref`. Real outputs and artifacts cross the jobs. The fake GitHub lists the jobs that hold or wait for a group, as `gh api .../concurrency_groups/<group>` reads them.
- **The pipelines:** most scenarios run the classic pipeline, one node per built-in stage (`src/testing/classic-codeman-task.yml`), which their agents are scripted for, or push one of their own. Four run the real `templates/codeman-task.yml`, a new copy's default, through a dynamic team ([the pipeline](scenarios.md#organizations-and-repositories)):

  | Scenario | Covers |
  | --- | --- |
  | `happy-path/default-template-to-done` | The whole default pipeline: a route that chooses `design` and `code`, the team with its merge agent, `resolve-conflicts` idle after the merge check, docs, review and preview |
  | `team/media-member-without-tool` | A media member, `image`, that no generator profile serves: its agent runs, with the warning in the team job's log and in its section of the run comment |
  | `generators/assets-in-a-team` | `assets` as a member, with its group's image generator: the pod prepares the image family for the run, and never a generator no run asked for |
  | `failures/route-fails-blocks` | A route whose result cannot be used: the task blocks and the team runs no agent; `/codeman continue` routes again, with the guidance, to done |

- **The jobs:** in the local runner image, plus `gh`, with the agent's [jail](../../runs/agent.md#the-jail).
- **The agent:** OpenCode itself, downloaded from a local npm cache and checked against its pinned integrity. A scripted model gives its replies.
- **GitHub:** every App token's permissions and every user's collaborator role, enforced. A token the fake did not give fails the scenario. The fake lists each token with the job that asked for it, as `<workflow file>/<job>`, such as `stage.yml/apply`, so a scenario checks that each job's token holds only what its workflow declares (`security/token-permissions`).
- **Google:** the OIDC, STS and IAM Credentials path, with its signature, audience and [attribute condition](../../glossary.md#attribute-condition). Firestore's emulator runs Codeman's security rules.
- **Pods:** the engines' official images, Ollama 0.40.10's and vLLM 0.32.0's CPU image, started by Codeman's bootstrap as on a real pod: it downloads Node.js and the e2e [gateway](../../glossary.md#gateway) from the fakes, checks their SHA-256, and runs the gateway, in front of the real engine on the CPU, with the same tiny model on both.
- **Generators:** in the `generators` profile, a group's pod runs the real [generator server](../../inference/generator-server.md) on the CPU, which its gateway downloads, checks and installs as on a real pod: the tiny FLUX.2 klein and Wan, a tiny random VoxCPM2, the real TripoSR at resolution 64, and the server's fake music ([decision 11](../../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#decisions)). The same group runs the OpenRouter generators' scenarios against the fake OpenRouter.
- **The release policy:** `open-key` checks the pinned releases against the fake OSV.dev before any pod, with the catalog's exceptions; `failures/release-blocked` adds an advisory that blocks.

Each scenario is a YAML file under [`e2e/scenarios/`](../../../e2e/scenarios/happy-path/openrouter-plan-only.yaml), by subject: `happy-path/`, `pods/`, `serverless/`, `parallel/`, `pools/`, `budgets/`, `failures/`, `commands/`, `profiles/`, `security/`, `pipeline/`, `checks/`, `team/` and `generators/` today. The catalogue is phase 5 of the [plan](../../plans/2026-10-20-end-to-end-test-suite.md#phase-5-the-scenario-catalogue).

## What it does not cover

- Real OpenRouter, Runpod, Google or GitHub accounts, and anything that costs money.
- vLLM on a GPU, and the production `vllm` image: the e2e vLLM pod uses vLLM's CPU image. [The pod check](#the-pod-check) starts them on a real GPU.
- The model's quality: replies are scripted.
- Real throughput, the proxy's 100-second cut, Runpod's real worker states and billing, and Workload Identity Federation's real behavior.
- arm64 hosts and AVX-512 paths.
- Pushes and pull requests: CI never runs the suite, and [the maintainer starts it by hand](#on-github-actions).

The [plan's out of scope](../../plans/2026-10-20-end-to-end-test-suite.md#out-of-scope) has the reasons.

### What the seams hide

The suite replaces some parts of the real path. What each replacement hides, no scenario can catch.

| Seam | Replaces | Hides |
| --- | --- | --- |
| The [e2e build's](../guide.md#the-e2e-build) redirects | The hosts of OpenRouter, Runpod, Salad, Google's STS, IAM Credentials and Firestore, Hugging Face's Hub, npm and OSV.dev, by the fakes' origins | The real services' TLS, DNS and behavior: the fakes follow `docs/web/`, which does not prove the services agree. The published `dist/` differs from the e2e bundle in its wiring |
| The fake Hub | Hugging Face's model information, from the `vllm` profile's model volume | Other models, and private, gated or disabled ones: the fake serves only what the volume holds, as public |
| The mirror | PyPI's JSON API, PyTorch's index, the wheels' hosts, GitHub's downloads, and for pods Hugging Face's files, from the `generators` profile's volume | Releases and files since the volume was filled: the indexes' upload times and SHA-256 are those of the fill. A tiny VoxCPM2 made in the fill stands for VoxCPM2's weights |
| Kinds on pods | Ollama's registry, which the e2e build does not reach: an Ollama model is a language model | A pod generator's inferred kind: the scenarios declare `kind` |
| The fake GitHub | GitHub's API, under `/api/v3` and `/api/graphql` as on GitHub Enterprise Server | github.com's own behavior where it differs from the fake |
| The simulator's emulated actions | `actions/checkout`, `create-github-app-token`, `upload-artifact` and `download-artifact` | The actions' own code, and GitHub's runner. An input the emulation lacks stops the run, such as `sparse-checkout`: no scenario names a [setup action](../../runs/agent.md#the-repositorys-setup-action), whose wiring `src/templates.test.ts` checks |
| act, for the scenarios [under act](#under-act) | GitHub's runner, with the actions' own code | What [act's limits](#acts-limits) list |
| The tee, in each pod | The agent's chat to the engine | The engine reads a short fixed prompt, not the agent's: real prefill, real context use and parsing of the agent's tool calls go untested |
| The tee's `/api/ps` and pull | Ollama's `size_vram`, and its registry pull | A real GPU's memory, and a pull from the registry |
| The jobs network's aliases | `nodejs.org` and `raw.githubusercontent.com`, which a pod's bootstrap downloads from, by the fake nodejs.org and the fake GitHub, with the session's test CA, which the e2e pod images add to their system's store | Those hosts' real TLS, CDN and answers. The fake GitHub serves the e2e bundle's gateway, not the published `dist/gateway.js` |
| The fake OSV.dev | OSV.dev's advisories, from records it holds: those OSV.dev gave on 2026-10-30, and the scenario's | Advisories published since: a scenario passes even when the real database would block a pinned release |
| The pod launcher | Runpod's and Salad's machines | The official images with the tee added, and vLLM's CPU image in place of its CUDA one. The pod's command runs as the arguments of the e2e image's entry point, which starts the tee first, not in place of the image's entry point |
| The simulator's masks | GitHub's runner's, which hide each secret a step registers and skip each job output holding one | The fake Google's access token, `owner`, the one the Firestore emulator takes as an admin: Codeman masks it, but the simulator does not, since a real token is random and a common word would hide every output with it, such as `select`'s `dispatches`. A log that printed the token would not show it masked |

## Before you run it

You need:

- an x86_64 machine: vLLM's CPU image is `linux/amd64` only, and so are the generators' Python and wheels;
- Docker with Compose, such as Docker Desktop;
- Node.js 24 and `npm ci` ([setup](../guide.md#setup));
- the disk and memory below.

### The first run's downloads

The first run with both profiles downloads about 6.4 GB and stores about 17 GB of images. Later runs download nothing: one-shot seed services check each model's digest and keep it in a named volume.

| Input | Needed by | Measured on the plan's machine |
| --- | --- | --- |
| The fakes', emulator's and job images' bases, the emulator's jar, `gh`, OpenCode | Every scenario | Not measured apart |
| `ollama/ollama:0.40.10` and `qwen2.5:0.5b` | The `ollama` profile | 3.37 GB of image (0.35.1's was 9.37 GB, 35 minutes to pull); 398 MB of model |
| Node.js 24.22.1's linux-x64 tarball | Both pod profiles | 58 MB, from nodejs.org, checked against `NODE_RELEASE`'s SHA-256 |
| `vllm/vllm-openai-cpu:v0.32.0` and `Qwen/Qwen2.5-0.5B-Instruct` | The `vllm` profile | v0.31.0's image: 6.73 GB, 25 minutes to pull (v0.32.0 is 1.72 GB compressed, against 1.57 GB); 1.0 GB of model |
| Python, both families' `cpu` wheels, the tiny models, TripoSR, BiRefNet, VoxCPM2's configuration, TripoSR's sources, and the indexes' pages | The `generators` profile, with Ollama's | Not measured yet; about 3.5 GB by the manifest, of which TripoSR's 1.7 GB and BiRefNet's 0.4 GB. Each file is checked against Codeman's manifest and locks |

> [!NOTE]
> Large pulls can fail midway, with `unexpected EOF`. Run the command again: the seeds retry and resume, and Docker keeps the layers it has.

Each input is pinned and audited in [dependencies](../dependencies.md#the-end-to-end-test-suite).

### Profiles and memory

A scenario's `profiles` field names the pods it needs. The runtime starts the profiles that the selected scenarios name. Scenarios run one at a time, so each scenario needs its own profiles' memory: the runtime refuses to start when Docker's memory is short of any selected scenario's, and names each such scenario.

| A scenario's profiles | Starts | Docker memory the runtime requires |
| --- | --- | --- |
| None, the default | The fakes, Firestore's emulator, and jobs | 2.5 GiB |
| `ollama` | Also Ollama's model seed, and Ollama pods | 4 GiB |
| `vllm` | Also vLLM's model seed, and a vLLM pod | 8 GiB |
| `generators` | Also Ollama's seed and the generators' two seeds, and a group's pod | 9 GiB |

A group's pod in the `generators` profile downloads and installs its families from the mirror on each start, as on a real pod: about 2 GB of wheels unpacked per family, plus TripoSR's and BiRefNet's weights for a 3D model, in its container. TripoSR peaked at 4.7 GB of memory at resolution 64 ([decision 11](../../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#decisions)). The agent's first call retries while the pod still prepares its generators ([scenarios](scenarios.md#the-agents-script)).

A vLLM pod peaks at about 5.5 GiB. Docker Desktop's default of 8 GB shows about 7.8 GB, which is short of what `vllm` requires. Two scenarios need `vllm`: `failures/fit-vllm-explicit` runs one vLLM pod and no agent; `parallel/vllm-two-seats`, the largest, peaked at 6.3 to 7.0 GiB of containers on a VM of 9.7 GiB: the pod at 4.5 to 5.2 GiB, two agent jobs at about 0.65 GiB each, the emulator and the fakes.

The largest `ollama` scenario, `parallel/four-tasks-one-pod`, peaks at about 5.6 GiB of containers: four agent jobs of about 0.75 GiB each, the pod at 2.1 GiB, the emulator at 0.3 GiB and the fakes. Five agent jobs and two pods, about 8.5 GiB, would not fit in 7.8 GB.

> [!IMPORTANT]
> For the `vllm` profile, set Docker Desktop's memory to 10 GB or more (Settings, Resources). Otherwise a run that selects a vLLM scenario, such as `npm run test:e2e -- parallel`, stops before it starts anything: "Docker has 7.7 GiB of memory, too little for a scenario: parallel/vllm-two-seats needs about 8.0 GiB, with the vllm profile. …". Select the other scenarios by name or tag to run them.

A vLLM pod takes about 7.5 minutes to serve on a CPU: about 1.5 to start, and about 6 for its first request, the gateway's tool-call probe. Scenarios run one at a time.

## Run it

1. Run one scenario:

   ```sh
   npm run test:e2e -- happy-path/openrouter-plan-only
   ```

   The runtime builds the e2e bundle, builds the images it lacks, starts the services with Compose, and runs the scenario. It prints `[e2e] PASS happy-path/openrouter-plan-only` with its time (34 to 39 s on the plan's machine), then a summary that ends with `1 passed, 0 failed.` With the images built and the services down, the whole command takes about a minute.
2. Run more: name tags, directories or files, or nothing for every scenario.
3. Stop the services with your last run's `--down`, or `docker compose -f e2e/infra/compose.yaml --profile ollama --profile vllm --profile generators down`. The named volumes stay, with the models.

The command exits 1 when a scenario fails or is not run, or when a [known bug's](#known-bugs) scenario passes, and 2 on an unknown option. Ctrl-C makes the scenario running now the last.

| Argument | Selects |
| --- | --- |
| None | Every scenario |
| A bare word, such as `happy-path` | The scenarios with that tag, and those under `e2e/scenarios/<word>/` |
| A path | That file or directory, from the working directory, else from `e2e/scenarios/`; or a scenario's ID, its path there without `.yaml` |
| `--profile=<group>` | Of those, the scenarios of one [profile](#profiles-and-memory): `ollama`, `vllm`, `generators`, or `none` for those that name no profile |
| `--down` | Stops the services after the run |
| `--no-build` | Starts Compose without rebuilding; builds only the missing images |

An argument that matches no scenario is an error, so a typo runs nothing.

> [!NOTE]
> The pod images hold the tee, from the fakes' sources. With `--no-build`, they keep the tee of their last build. The gateway is the e2e bundle's of the run, which each pod downloads.

- **Services stay up** between runs, so the next run starts in seconds. Compose recreates only what changed.
- **Each scenario starts fresh:** every fake is reset, the store is a new Firestore project, and the runtime removes the scenario's containers when it ends. A scenario fails at once if anything of an earlier one is left.
- **The pod launcher** listens on `127.0.0.1`, which Docker Desktop's `host.docker.internal` reaches. `CODEMAN_E2E_LAUNCHER_HOST` sets another address: on Linux, the default bridge's, which is what `host.docker.internal` [resolves to there](../../web/docker/dockerd.md#host-gateway).
- **`e2e/.out/session.json`** keeps the session's control tokens, so the running services stay usable. Both `e2e/.build/` and `e2e/.out/` are ignored by git.

## On GitHub Actions

The maintainer starts the suite by hand, on GitHub's standard runners, with [`.github/workflows/e2e.yml`](../../../.github/workflows/e2e.yml). It never runs on a push, pull request or schedule.

- **Start it:** on GitHub, **Actions**, **E2E**, **Run workflow**, or with `gh`. This needs [write access, and the workflow on the default branch](../../web/github/manually-running-a-workflow.md).

  ```sh
  gh workflow run e2e.yml
  gh workflow run e2e.yml -f selectors="pods/ollama-keep-and-release budgets"
  gh workflow run e2e.yml -f selectors=generators
  ```

  Locally, `npm run test:e2e -- --profile=generators` runs the `generators` group, and `npm run test:e2e -- generators` the scenarios tagged so.

- **What runs:** with no selectors, one job per `--profile=` group, so no runner holds both profiles' images, and one group's failure does not stop the others. With selectors, those scenarios in one job. Each job downloads its images and models again: there is no cache.
- **What it costs:** nothing on a public repository, whose [standard runners are free](../../web/github/github-hosted-runners-reference.md#standard-github-hosted-runners-for-public-repositories).
- **What it can reach:** only `contents: read`, and no secret, variable or environment: every key in a run is a fake's: random for the session, or a constant of the suite's code. The same workflow's `pod` and `openrouter` checks are the only jobs with a secret ([below](#from-the-workflow), and [the OpenRouter check](openrouter-check.md)).
- **On a failure:** download the job's `e2e-report-<group>` artifact, kept one day, then [read the failure](#read-a-failure). The logs show `df -h` and `docker system df` before and after the suite.

## The pod check

The suite runs no engine on a GPU. The pod check does: [`e2e/live/pod.ts`](../../../e2e/live/pod.ts) starts real pods on Runpod or [Salad](#on-salad), from the sources, so no redirect of the [e2e build](../guide.md#the-e2e-build) applies.

> [!WARNING]
> It costs money: each pod is billed while it runs. Ask the maintainer before running it; they decide whether and where it runs.

### What it does

1. Checks its inputs, each against a strict pattern, and never repeats a wrong one.
2. Checks the gateway the pods will download: `dist/gateway.js` on raw.githubusercontent.com at the run's commit must have the checkout's SHA-256. The commit is `GITHUB_SHA` in GitHub Actions, the one `actions/checkout` checks out and so the one `open-key` gives pods; else `git rev-parse HEAD`. It must be pushed.
3. For each check that creates a pod, [chooses its GPU](#how-it-chooses-the-gpu): the cheapest with room, under the run's cost cap, 2 USD unless `max-usd` raises it.
4. Runs each check with Codeman's own path: `PodInference`, the real `Runpod` or `Salad`, the real release policy with OSV.dev, and a pod registry in memory. Its pods carry `CODEMAN_ORGANIZATION=codeman-pod-check`, and a pool of their own run.
5. Terminates every pod it created, and any other of its pool, then checks with the provider that each is gone: on success, on a failure, at its max minutes, and on SIGINT or SIGTERM. Before each of its pods ends, it [keeps the pod's log](#the-pods-logs), when given a directory.

| Check | Starts | Passes when |
| --- | --- | --- |
| `ollama`, `vllm` | A pod from the catalog's official image through the bootstrap, with `qwen2.5:0.5b` or `Qwen/Qwen2.5-0.5B-Instruct` | The gateway's `/admin/status` reports `NODE_RELEASE`'s Node.js version and the SHA-256 of the gateway at the commit, and the pod got the bootstrap as its command with both; `/health` is ready; the fit is wholly on the GPU; one chat completion answers through Runpod's proxy or Salad's Container Gateway; Codeman ends the run |
| `blocked` | No pod: Ollama's pinned release without its exceptions | The release policy blocks it, from OSV.dev's advisories, and no pod is created |
| `unfit` | No pod: a vLLM pod with `max-model-len: 32768` and `max-num-seqs: 256`, which no listed GPU holds | [Codeman's estimate](../../settings/vllm.md#the-fit-estimated) refuses it with the fit's message (`error=FitRefused`), and no pod is created. The gateway's own fit message stays with the suite's `failures/fit-vllm-explicit` |
| `generate` | A group's vLLM or Ollama pod on a GPU of 24 GB or more, with the manifest's generator of each kind asked | The [third stage](../../inference/pods.md#the-third-stage) ends ready; each kind's file has its format; the engine answers a chat after each job, or during it when the services coexist. See [the generate check](#the-generate-check) |

### The generate check

It measures what decisions 6 and 19 of the [plan for generators](../../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md) need: each generator's peak and idle GPU memory, for `GENERATOR_PEAKS` and `GENERATOR_IDLE` ([`src/inference/generators.ts`](../../../src/inference/generators.ts)), and how the engine swaps. It runs on Runpod and on [Salad](#on-salad).

1. **The pod:** Codeman's group pod, with the first model of each kind asked in [`generators/manifest.json`](../../../generators/manifest.json), on a GPU of 24 GB or more: Wan2.2 needs 24 GB. Its disk is what `open-key` gives any group pod: the engine's, plus the models' files and 16 GB per family (`disk_gb` on `generate.start`). So is its [host memory](../../inference/pods.md#the-hosts-memory): the generators', the engine's part and 2 GiB, by the engine and the mode (`host_memory_gb` on `generate.start`). Its services swap, or coexist when what the generators need fits the GPU beside the model, as for any group's pod ([side by side](../../inference/pods.md#side-by-side)): so a dispatch without the video on 24 GB, with the video alone on 32 GB, or with every kind on 48 GB and up, runs them side by side.
2. **The engine:** `--generate-engine=vllm`, the default, serves `Qwen/Qwen2.5-0.5B-Instruct`; `ollama` serves `qwen2.5:0.5b`, the models of the `vllm` and `ollama` checks.
3. **The swap:** Ollama unloads with `keep_alive: 0`. vLLM sleeps at level 1 when the host's memory holds it, as Codeman does by default ([vLLM's sleep](../../inference/pods.md#vllms-sleep)): `--vllm-swap=sleep`, the default. `restart` gives the pod `vllmSwap: restart`, so vLLM stops and starts again. On Ollama, `vllm-swap` is ignored, and the `inputs` line says `vllm_swap=ignored`, so that the workflow's default does not refuse an Ollama dispatch.
4. **The third stage:** the check opens its run with the kinds asked (`generatorKinds`), so the pod prepares their generators at once. It reads `/admin/status` every 30 seconds until the generators are known and each family and model asked is prepared (`generate.install`, with `install_s`). One that failed fails the line.
   - **A silent gateway:** 5 reads in a row without a status fail the check, with the last one's HTTP status (`http_status`) and the pod's state at its provider (`pod_status`): `running`, `stopped`, or `gone` when the provider no longer has it. A pod `stopped` on its own may mean that the account's credits ran out ([Salad](../../installation/salad.md#troubleshooting), [Runpod](../../installation/runpod.md#troubleshooting)).
   - **The first prompt:** then one chat before any job (`generate.warm`, with `chat_s`). The engine's loads run no prompt, so a cost paid once, such as CUDA compiling an engine's kernels, shows here and not in the first job's chat.
5. **Each kind,** in the order asked, through the tools' own pod client ([`src/tools/pod.ts`](../../../src/tools/pod.ts)) with the run's token, at the settings asked. The file's format is read from its bytes. Then the supervisor's measures (`generators.measured`). The chat depends on `generators.swaps` in `/admin/status`, read once the third stage is ready:
   - **They swap:** one chat after the job, which waits for the engine to load again.
   - **They coexist:** one chat sent as soon as the gateway queued the job, through the same path, while the generator loads and runs (step 27 of the plan). The line fails if that chat or the job fails.
6. **The end:** Codeman ends the run, and the pod goes as every check's does.

| `--generate-settings` | What each job gets |
| --- | --- |
| `cheap`, the default | An image of 512×512 in 4 steps, a video of 640×352 and 25 frames in 20 steps, 10 seconds of speech and of music, and a 3D model at resolution 128 |
| `default` | Only each task's required parameters: the prompt, or the speech's text. The [generator server's defaults](../../inference/generator-server.md#a-job) apply: an image of 1,024² in 4 steps, a video of 1,280×704 and 121 frames in 50 steps, up to 30 seconds of speech, 30 seconds of music, and a 3D model at resolution 256 |

The 3D model's source is the image made before, or the check's own PNG of a red disc, with either settings.

> [!NOTE]
> At `default`, a video may need more than 24 GB, and much longer than at `cheap`. The tool waits up to 60 minutes for it, but the run stops at its own max minutes, 60 on Runpod and 120 on Salad, and cost cap, which still hold. Dispatch a video at `default` alone (`generate-kinds=video`), on a 32 GB GPU.

**A host whose CUDA is too old** for vLLM's image or the generators' torch ([CUDA](../../inference/pods.md#creating)) ends `generate.start` or `generate.install` with `result=infrastructure`, `error=HostCudaTooOld`, and the host's version and the one needed (`host_cuda`, `needed_cuda`): the host's fault, as Salad's [lost node](#on-salad). `done` then says `infrastructure` if no other check failed.

**A GPU Ollama cannot use,** a model with no byte on a GPU it fits ([wholly on the GPU](../../settings/ollama.md#wholly-on-the-gpu)), ends `generate.start` with `result=infrastructure`, `error=HostGpuUnusable`, and the gateway's message, which names the GPU as `nvidia-smi` describes it. The `ollama` and `vllm` checks' `<engine>.start` end the same way for either fault of the host.

**A host that runs out of memory** while a generator loads or runs, as the gateway tells from the cgroup's OOM kills ([the host's memory](../../inference/pods.md#the-hosts-memory)), or before one loads, by the gateway's [check before every job](../../inference/pods.md#before-every-job), ends that kind's `generate.<kind>` line with `result=infrastructure`, `error=HostMemory` and `host_memory_limit_gib`, the pod's memory limit. The other kinds still run; the check ends as `infrastructure` when no other line failed. When the limit was at or above what the pod asked, the fault is Codeman's estimate: the line has `result=fail`, `error=MemoryEstimate`, `host_memory_limit_gib` and `host_memory_asked_gb`.

**A GPU that fails a job** with a CUDA error, then the [check the gateway runs after it](../../inference/pods.md#after-a-jobs-cuda-error), ends that kind's line with `result=infrastructure` and `error=HostGpuUnusable`. The other kinds still run; the check ends as for the host's memory. A job whose GPU passes that check ends as `fail`, with its own error.

Each `generate.<kind>` line gives what the maintainer records, a failed job's too, as far as it went:

| Field | What it measures |
| --- | --- |
| `generate_s` | The job, as the tool waits for it: submission to download |
| `swaps` | Whether the pod's services swap (`true`) or coexist (`false`), as the supervisor says |
| `chat_during_job_s`, `chat_during_job_http_status` | When they coexist: the chat sent during the job, and its HTTP status |
| `unload_s`, `gpu_after_unload_mib` | vLLM's unload before the job, and the GPU's memory then |
| `vllm_swap_way` | How vLLM's last swap went: `sleep`, or `restart` when it was asked, or when the memory rule or a failure replaced a sleep (the pod's log says why). None on Ollama |
| `server_start_s`, `load_s`, `run_s` | The family's server's start, the model's load, and the job's run |
| `gpu_before_mib`, `gpu_peak_mib` | The GPU's memory before the job and at its peak, read with `nvidia-smi` at each poll |
| `gpu_allocated_peak_mib`, `gpu_reserved_peak_mib` | PyTorch's own peaks in the generator server, the model's load included: what its tensors took, and what it reserved for them ([the GPU's memory](../../inference/generator-server.md#the-gpus-memory)). The figure for `GENERATOR_PEAKS` is the allocated peak, plus what `gpu_peak_mib` has beyond `gpu_before_mib` and the reserved peak, plus a margin |
| `gpu_idle_mib` | What the family's process still holds on the GPU once the job ended and its cache was released, its CUDA context included ([how it is read](../../inference/pods.md#swapping)). The figure for `GENERATOR_IDLE`, plus a margin, from a job that succeeded: a failed one's model is unloaded |
| `gpu_memory_mib` | The GPU's total memory: `nvidia-smi`'s, from the supervisor, else the catalog's GB read as GiB |
| `host_memory_before_mib`, `host_memory_peak_mib` | The pod's host memory before the job and at its peak, every process's, a sleeping vLLM's weights included, without the files' cache, read at each poll |
| `host_memory_need_mib`, `host_memory_room_mib` | The gateway's last [check of the host's memory](../../inference/pods.md#before-every-job) before the job: what it needed, and what the pod could still use |
| `host_memory_action` | What that check did to make room, when there was none at first: `servers-stopped` (idle generator servers), `engine-out` (the engine too) or `refused` (the job failed). None when there was room |
| `engine_load_s`, `gpu_after_load_mib`, `chat_s`, `chat_http_status` | When they swap: the engine's load after the job (vLLM's wake-up, with `sleep`; Ollama's, on Ollama), the GPU's memory then, and the chat that waited for it. `engine_load_s` was `vllm_load_s` before 2026-12-11 |

> [!NOTE]
> A dispatch with `generate-kinds=video` downloads about 35 GB; at `cheap`, its video took under 3 minutes on an L4 ([what the checks measured](../../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#what-the-checks-measured)).

### How it chooses the GPU

With `--gpu=auto`, the default, each check that creates a pod has its own list of GPU types, `CANDIDATES` in [`check.ts`](../../../e2e/live/check.ts): 16 to 24 GB, enough for a 0.5B model and not much more. `unfit` takes only GPUs far below the K/V cache it asks, about 103 GB, and skips one the catalog lists with 48 GB or more. `generate` takes the 24 GB ones and two of 32 GB, `NVIDIA GeForce RTX 5090` and `NVIDIA RTX 5000 Ada Generation`. The 96 GB `NVIDIA RTX PRO 6000 Blackwell Server Edition` and `Workstation Edition` are for an explicit `--gpu` only, never `auto`.

1. **Read.** For each GPU type, on Secure Cloud and, with `--community=true`, Community Cloud, it reads Runpod's catalog: price, memory and availability, with CUDA 13.0 for vLLM and for `generate` on either engine ([get a GPU type](../../web/runpod/get-a-gpu-type.md)). For `generate`, also with `minRamPerGpu`, the least host memory the pod may ask, computed as `open-key` does from the manifest and the model on Hugging Face: whether the services swap depends on the GPU, so the smaller of the two needs, which leaves out no GPU type that could serve. `<check>.gpu` prints it as `host_memory_gb`, and `no_room` counts the GPU types without such hosts with room. `open-key` then reads the room again with the exact need. An ID the catalog does not know (404) is skipped.
2. **Keep.** It keeps those with room (`LOW`, `MEDIUM` or `HIGH`) whose price keeps the run within its cap.
3. **Rank.** It takes the cheapest; ties keep the list's order, Secure Cloud first. For `generate` with `--generate-settings=default` and a video, those of 32 GB or more come first, and `<check>.gpu` adds `preferred_memory_gb=32`; a 24 GB one is tried only when none of them has room within the cap. The `<check>.gpu` line names the choice, with how many candidates it considered and why it skipped the others.
4. **Fall back.** When Runpod then has no room after all, it tries the next one, 3 GPU types at most. Each attempt has its own `<check>.start` line.

The pod is created on the chosen cloud through Codeman's own `hosts` setting, `[secure]` or `[community]`. An explicit `--gpu=<id>` reads that GPU type alone, on the allowed clouds, and tries it once, for any check, `generate` included.

> [!NOTE]
> The 32 and 96 GB IDs come from Runpod's [GPU types](../../web/runpod/gpu-types.md), as refreshed on 2026-12-11. An ID the catalog does not know is skipped, as any other.

**The cost cap holds for the whole run:** what its pods cost so far, at their prices, plus the prices of the pods still running and the next one for the run's remaining time, must stay within the cap: 2 USD, or what `--max-usd` asks for the dispatch, up to 5 USD, such as 3 for an RTX PRO 6000 on Secure Cloud (decision 22 of the plan for generators). A pod whose creation's answer was lost counts as running.

> [!WARNING]
> On Community Cloud, the pod runs on a third party's machine ([self-hosted inference's risks](../../security/risks.md#self-hosted-inference)). It gets what every Codeman pod gets: the bootstrap's URLs and SHA-256, the model and settings, the admin token's hash, and Runpod's own pod-scoped key, with which the gateway terminates its pod. Never the account key. The run's token and the admin token for that pod reach it in requests, and open only that pod's gateway.

### On Salad

With `--provider=salad`, the check runs the same checks, `generate` included, on SaladCloud, through Codeman's [Salad adapter](../../installation/salad.md), each pod a container group of one replica reached through the Container Gateway ([`salad.ts`](../../../e2e/live/salad.ts)):

- **Priority:** High, which no other workload preempts. A node can still be lost.
- **GPU:** with `auto`, it reads the organization's [GPU classes](../../web/salad/list-the-gpu-classes.md), keeps the NVIDIA ones of 16 to 24 GB with a price at High (of 24 GB or more for `generate`), and asks [GPU availability](../../web/salad/get-gpu-availability.md) for each: those with nodes available at High have room. Then it keeps, ranks and falls back as on Runpod, a video at `default` preferring 32 GB classes too. The `<check>.gpu` line gives `available_nodes` instead of Runpod's availability.
- **A chosen GPU:** `--gpu=<id>` takes one of the Runpod IDs in `GPU_TYPES`, and the check keeps only the classes of that GPU's model, whatever their memory, as an explicit GPU type on Runpod: the ID without `NVIDIA` and `GeForce` must equal the class's name before its memory, case and spaces aside. `NVIDIA GeForce RTX 5090` takes `RTX 5090 (32 GB)`; `NVIDIA GeForce RTX 3090` takes `RTX 3090 (24 GB)`, never `RTX 3090 Ti (24 GB)`. It tries one class, once, and the `<check>.gpu` line names the classes it read in `classes`. When Salad lists none, the check creates no pod and says so:

  ```text
  [pod-check] ollama.gpu result=pass gpu="RTX 5090 (32 GB)" cloud=community price_per_hour_usd=0.6 memory_gb=32 available_nodes=5 classes="RTX 5090 (32 GB)" candidates=1 eligible=1 no_room=0 missing=0 over_cap=0
  [pod-check] generate.gpu result=fail reason="Salad lists no GPU class for NVIDIA L4."
  ```

- **Time:** the run's max minutes are 120 by default and at most, against 60 on Runpod: a slow node is moved after downloading its image for up to 2 minutes per GB, 3 times at most, which Salad does not bill ([decision 30](../../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#decisions)). The cost cap counts the price over those 120 minutes.
- **Disk:** the adapter keeps a container's `storage_amount` within its class's `max_storage`. When the pod's disk, which `generate`'s generators raise, exceeds it, the check creates no pod and says so.
- **Memory:** for `generate`, a class whose `max_ram` (or Salad's 60 GB) is below that host memory has no room: `no_room` counts it, as on Runpod.
- **Hosts:** Salad's are community ones, so `--community=false` is refused.
- **Salad's 502, 503 and 504:** a `GET` or a `DELETE` of the adapter, and the check's own reads of the GPU classes and the instances, are tried again 3 times, after 2, 4 and 8 seconds, when Salad answers one of them ([creating](../../inference/pods.md#creating)). A `POST`, such as the check's availability read, never is.
- **A lost node:** a check that fails after Salad moved its pod's instance to another machine, its container having been created on both, prints `<event>.infrastructure`, `result=infrastructure`: the node's failure, not Codeman's. `done` then says `infrastructure` if no other check failed. The exit code is still 1. A node lost with no replacement seen yet stays a plain failure.
- **Cost:** Salad has no billing API, and bills an instance per second only while it is `running`: not while a node is allocated, the image downloads or the container is created ([billing](../../web/salad/saladcloud-pricing.md#billing)). At each read of a pod's state, the check also reads its group's [instances](../../web/salad/list-container-group-instances.md): the running instance's `update_time` is when it started running, and the first read that no longer shows it running ends it. `<check>.end` and `done` print `cost_usd` for that time at the listed price, with `cost_basis=billed`; when the check could not tell, because Salad gave no time or the pod moved, for the pod's whole life, with `cost_basis=upper_bound` (`mixed` when some pods are known). `<check>.end` adds `estimate_usd`, Codeman's own estimate of the run, which counts from when Salad began billing the pod when Codeman can tell, else from the pod's creation ([spend](../../budget/spend.md#the-months)). `done` keeps `pods_cost_usd`, every pod's whole life, which the run's cap counts.
- **Phases:** each start line, `ollama.start`, `vllm.start` and `generate.start`, passed, failed, unavailable or stopped, gives the length of each phase of the pod's instance on its way to running ([a Salad pod's phases](../../inference/pods.md#a-salad-pods-phases)): `allocating_s`, from the group's creation; `downloading_s`, the image; and `creating_s`, to `running`; then `serve_s` as before, which holds them. Each phase starts at the instance's `update_time` as Codeman's reads give it, else at the read that first showed it, but never before the last read that showed the phase before it; a running group's start is the running instance's `update_time` that the cost reads. A phase lasts until the next one starts or, for a start that ended in it, until the last read; a phase whose end fell between two reads, its next phase unseen, is left out. A start that ended while the image downloaded adds `pulling_progress`, the last seen, as a percentage in whole points, as the run's log says it. A start's `reason` names the phase it ended in. Runpod's lines give theirs in its own words ([on Runpod](#on-runpod)). For example:

  ```text
  [pod-check] ollama.start result=pass engine=ollama ... create_s=0.4 allocating_s=8 downloading_s=392 creating_s=100 reallocations=0 gateway_s=500 serve_s=504
  [pod-check] ollama.start result=fail error=Error reason="The pod did not serve within 25 minutes: it was still creating its container." ... pods=1 allocating_s=8 downloading_s=392 creating_s=1100 reallocations=0
  ```

  A start that the run's stop cuts short, at its max minutes or on a signal, still prints its line, with `result=stopped` and the phases so far, before the check's own `stopped` line:

  ```text
  [pod-check] ollama.start result=stopped reason="The run reached its max minutes." engine=ollama model=qwen2.5:0.5b attempt=1 gpu="RTX 3090 (24 GB)" ... pods=1 allocating_s=8 downloading_s=222 pulling_progress=30 reallocations=0
  [pod-check] ollama result=stopped reason="The run reached its max minutes."
  ```

- **Slow nodes:** Codeman moves a pod off a node that downloads its image too slowly, 3 times at most ([a slow node](../../inference/pods.md#a-slow-node)). Each start line gives `reallocations`, the moves made, 0 when none; the phases' lengths add up over the nodes. A start whose 4 nodes were all too slow is `result=unavailable error=PodUnavailable`, as one that got no machine, and the check tries its next GPU class. The pod's file lists each move among the reads ([the pods' logs](#the-pods-logs)). A machine the pod only downloaded on is no lost node: it bills nothing, and makes no failure `infrastructure`. For example:

  ```text
  [pod-check] ollama.start result=unavailable error=PodUnavailable message="Pod [hidden] found no node that downloads its image fast enough: 4 nodes, the last at 2% after 5 min." ... allocating_s=120 downloading_s=1200 pulling_progress=2 reallocations=3
  ```

- **`probe`:** a diagnostic, on Salad only, that creates no running pod. It builds the Ollama pod's container group request as the adapter does, on the class `ollama` would take, and finds what in its command Salad refuses (`probeCommand` in [`salad.ts`](../../../e2e/live/salad.ts)): the whole body and the body without a command, then a bare `/bin/sh -c :`, then each item that runs a download tool alone, and the command's last two; the first item refused token by token, or by the shortest run of its tokens; a few single words, such as `curl`; and, when no such item is refused, a binary search over the command's prefixes and sizes. Every request has `autostart_policy: false`, so no instance starts and nothing is billed; each group Salad creates is deleted at once; requests are 300 ms apart, 50 at most, and a 429 stops it. Each `probe.<variant>` line gives the command's size, an item's or token's index and length, or a word by its name, the HTTP status and, for a refusal, the problem's text, the names of its top-level keys, its `type`, its `traceId`, its media type and size. The `probe` line names the cause, and the items, tokens and words refused. It passes when Salad accepts the whole body.
- **CUDA:** Salad does not document its hosts' CUDA version, which vLLM's image and the generators' torch need at 13.0, and Codeman cannot check it before creating the pod. The `vllm` and `unfit` checks passed on an RTX 3080 Ti Laptop (16 GB) on 2026-11-24; a `vllm` failure for that reason is a finding about Salad, not a defect of the check. `generate` names it `infrastructure` ([the generate check](#the-generate-check)).

> [!WARNING]
> Salad's key is a user's, and reaches every organization the user belongs to ([the Salad adapter](../../installation/salad.md)). The pods never get it. Unlike Runpod's, a pod gets no key of its own: it ends by exiting.

> [!NOTE]
> The bootstrap runs nothing whose SHA-256 differs from its pod's environment. So the Node.js version and the gateway's SHA-256 that the gateway reports ([routes](../../inference/self-hosted.md#routes)) prove what it checked: `node` and `gateway_sha256_match` in the output.

### On Runpod

Runpod's pods are measured as Salad's, in Runpod's words ([a Runpod pod's states](../../inference/pods.md#a-runpod-pods-states)):

- **States:** each start line, passed, failed, unavailable or [stopped](#on-salad), gives `provisioning_s`, from the pod's creation to the first read that shows it `STARTING`, and `starting_s`, to its container's start (`startedAt`), or to the last read for a start that ended there. Runpod gives no image progress, so no `pulling_progress`. Runpod may say `RUNNING` from the first read while the host still pulls the image, and the line then gives neither ([a Runpod pod's states](../../inference/pods.md#a-runpod-pods-states)): the pull's lengths come from the system log instead (below).
- **The gateway's first answer:** on every provider, a start line whose pod's gateway answered gives `gateway_s`, from the pod's creation to the first `GET /health` that the gateway itself answered, ready or not, as the check's clock saw them; a provider's proxy answering for it does not count.
- **Slow hosts:** Codeman replaces a pod whose gateway has not answered past its image's budget, counted from its creation, or whose image has not started downloading after 2 minutes, with a new one, whatever Runpod's state says, 3 times at most ([a slow Runpod host](../../inference/pods.md#a-slow-runpod-host)). Each start line gives `replacements`, 0 when none; the states' lengths add up over the pods of the start. A start whose 4 pods were all too slow is `result=unavailable error=PodUnavailable`, and the check tries its next GPU type. Every pod is tracked and terminated, the ones given up included, and each has its own file ([the pods' logs](#the-pods-logs)).
- **The pull:** the `<check>.log` line of each pod reads its system log's lines of the pull, in seconds from the pod's creation as Runpod gives it: `pull_start_s`, the first layer's `Downloading`; `pull_s`, the last `Pull complete`, else, after a pull that `create container: still fetching image …` shows, the container's start; and `container_start_s`, the first `start container …: begin`. A field whose lines the log lacks, as for an image the host already had, or lines past the last 500, is left out. The check reads only the lines' times and these fixed words. The system log is read at the pod's end, so these fields come after the start line.
- **Cost:** Runpod bills each pod from its creation. `<check>.end`'s `cost_usd` adds the pods given up for the start to Codeman's cost of the run, and gives them as `replaced_cost_usd`; `done`'s `pods_cost_usd` counts every pod. For example:

  ```text
  [pod-check] ollama.start result=pass engine=ollama ... create_s=0.6 replacements=1 gateway_s=80 serve_s=482
  [pod-check] ollama.log result=pass file=ollama-2.log lines=69 system_lines=8 pull_start_s=3 pull_s=71 container_start_s=72
  [pod-check] ollama.end result=pass cost_usd=0.043 replaced_cost_usd=0.031 total_s=500
  [pod-check] ollama.start result=unavailable error=PodUnavailable message="Pod [hidden] found no host that starts its image fast enough: 4 pods, the last with no answer from its gateway after 6 min 50 s." ... pods=4 provisioning_s=40 starting_s=1600 replacements=3
  ```

### Run it

1. Put the Runpod key in the environment, without it reaching the shell's history:

   ```sh
   read -rs CODEMAN_RUNPOD_API_KEY && export CODEMAN_RUNPOD_API_KEY
   ```

   On Salad, its key, organization and project instead:

   ```sh
   read -rs CODEMAN_SALAD_API_KEY && export CODEMAN_SALAD_API_KEY
   export CODEMAN_SALAD_ORGANIZATION=<organization> CODEMAN_SALAD_PROJECT=<project>
   ```

2. Run the checks, from a clean checkout of a pushed commit:

   ```sh
   node e2e/live/pod.ts --checks=ollama,vllm,blocked,unfit
   ```

| Option | Environment variable | Default |
| --- | --- | --- |
| `--provider=<name>` | `CODEMAN_POD_CHECK_PROVIDER` | `runpod`. Or `salad` |
| `--gpu=<id>` | `CODEMAN_POD_CHECK_GPU` | `auto`: [the cheapest with room](#how-it-chooses-the-gpu). Or one of the Runpod IDs in `GPU_TYPES` ([`check.ts`](../../../e2e/live/check.ts)), which on Salad takes [the classes of its model](#on-salad) |
| `--community=<bool>` | `CODEMAN_POD_CHECK_COMMUNITY` | `true`: Community Cloud too. `false`: Secure Cloud only, on Runpod |
| `--checks=<list>` | `CODEMAN_POD_CHECK_CHECKS` | `ollama,vllm` |
| `--ollama-model=<name>` | `CODEMAN_POD_CHECK_OLLAMA_MODEL` | `qwen2.5:0.5b` |
| `--vllm-model=<id>` | `CODEMAN_POD_CHECK_VLLM_MODEL` | `Qwen/Qwen2.5-0.5B-Instruct` |
| `--max-minutes=<n>` | `CODEMAN_POD_CHECK_MAX_MINUTES` | `60` on Runpod and `120` on Salad, the most on each, from 15: the run stops there, and terminates its pods |
| `--max-usd=<n>` | `CODEMAN_POD_CHECK_MAX_USD` | `2`, above 0 and at most 5, with two decimals at most: the run's [cost cap](#how-it-chooses-the-gpu); the workflow's `max-usd` |
| `--generate-kinds=<list>` | `CODEMAN_POD_CHECK_GENERATE_KINDS` | `image`. Any of `image`, `video`, `speech`, `music` and `3d`, each once, for the `generate` check |
| `--generate-engine=<engine>` | `CODEMAN_POD_CHECK_GENERATE_ENGINE` | `vllm`. Or `ollama`, for the `generate` check |
| `--generate-settings=<settings>` | `CODEMAN_POD_CHECK_GENERATE_SETTINGS` | `cheap`. Or `default`, the generator server's, for the `generate` check |
| `--vllm-swap=<mode>` | `CODEMAN_POD_CHECK_VLLM_SWAP` | `sleep`, Codeman's default. Or `restart`, for the `generate` check on vLLM; ignored on Ollama |
| `--logs-dir=<path>` | `CODEMAN_POD_CHECK_LOGS_DIR` | None: no log is kept. A path of letters, digits, `.`, `_`, `-` and `/`, without `..`, where [the pods' logs](#the-pods-logs) go |
| `--cleanup` | – | Off. Only terminates every pod that carries `CODEMAN_ORGANIZATION=codeman-pod-check` on the provider, as a workflow's last step would |

It exits 0 when every check and the cleanup pass, 1 otherwise, and 2 on a wrong input.

> [!CAUTION]
> Run one at a time. Codeman's sweep terminates the pods of `codeman-pod-check` that its pool does not hold, so a run terminates another's. That also ends an earlier run's leftovers, which the output counts.

### From the workflow

The same workflow runs it, with the input `check` set to `pod`, on the branch to check. The run's commit must hold the `dist/gateway.js` the check expects.

```sh
BRANCH=features/my-change   # the branch to check
gh workflow run e2e.yml --ref "$BRANCH" -f check=pod -f pod-checks=ollama,vllm
gh workflow run e2e.yml --ref "$BRANCH" -f check=pod -f provider=salad
gh workflow run e2e.yml --ref "$BRANCH" -f check=pod -f pod-checks=generate \
  -f generate-kinds=image,speech,music,3d -f generate-engine=ollama
```

- **Inputs:** `provider`, `runpod` by default, or `salad`; `gpu`, `auto` by default, or one of the IDs in `GPU_TYPES`, which on Salad takes the classes of its model; `community`, true by default, and required on Salad; `pod-checks`, `ollama` by default; for the `generate` check, `generate-kinds`, `image` by default, `generate-engine`, `vllm` or `ollama`, `generate-settings`, `cheap` or `default`, and `vllm-swap`, `sleep` or `restart`. The models and the max minutes keep the script's defaults.
- **The account:** in the `E2E` environment, which admits only `main`, `features/*` and `fixes/*`: the secret `CODEMAN_RUNPOD_API_KEY`, or the secret `CODEMAN_SALAD_API_KEY` with the variables `CODEMAN_SALAD_ORGANIZATION` and `CODEMAN_SALAD_PROJECT`. Only the pod job names the environment, and only its two steps that call the provider get the chosen provider's account, the other's values being empty; `npm ci` runs before, without them.
- **One at a time:** the job's `concurrency` group is `pod-check`, and a second run waits.
- **Cleanup:** a step, `if: always()`, runs `--cleanup`. The check's step stops at 130 minutes, after the script's own 60 on Runpod or 120 on Salad and its pods' end, and the job at 145, so that the cleanup and the upload still run.
- **Output:** only the [allowlisted lines](#what-it-prints) in the job's log. [The pods' logs](#the-pods-logs) go to `$RUNNER_TEMP/pod-logs`, which a last step, `if: always()`, uploads as the artifact `pod-logs-attempt-<attempt>`, kept 1 day (`retention-days: 1`, as the organization's own setting), with `actions/upload-artifact` at `043fb46` (v7.0.1), as Codeman's other workflows pin it. [`e2e/workflow.test.ts`](../../../e2e/workflow.test.ts) holds these rules.

#### The pods' logs

What a pod printed explains what happened on it, which the check's lines only measure. With a logs directory, before the check terminates each pod it created, on success, on a failure, at a failed start, or in the cleanup:

1. It fetches the gateway's [log](../../inference/pods.md#the-pods-log) with `GET /admin/log` and the pod's admin token, within 20 seconds, once per pod. An answer `503`, which Salad's Container Gateway gives while no ready instance takes the request ([troubleshooting](../../web/salad/troubleshooting-salad-container-engine-workloads.md#my-container-group-is-running-but-i-get-503-errors-with-the-container-gateway)), is asked again every 10 seconds, for a minute at most; no other answer is.
2. It replaces again, with `[hidden]`, every value the run hides: the providers' keys, Salad's organization and project, any variable of its environment named as a key, a token, a password, a secret or credentials, each admin token and nonce, the run's token, and each pod's ID and address. The gateway already replaced the secrets it holds, which the check does not know, such as Runpod's pod-scoped key.
3. It writes `<check>-<n>.log`, `n` the pod's rank in the run, readable by its owner only. A pod's ID never names the file. A log it cannot fetch writes one line that says why, cleaned as a message, and the check goes on. Then, where the provider says where its pods are, comes the pod's history, as for a pod that never ran (below).
4. It prints one line, `<check>.log`, with the file's name and its count of lines, or `result=unavailable` and the gateway's HTTP status. The job's log never shows a pod's lines.

A pod that never ran has no gateway to ask. When the provider says where its pods are on their way to running, as Salad and Runpod do ([Salad's phases](#on-salad), [Runpod's states](#on-runpod)), and no read saw the pod running, the check fetches nothing, and the line is `<check>.log result=unavailable file=<file> reason=never-ran`. The file says where the pod was last seen, then lists each read that changed its phase or its image's progress, timed from its creation, so that a slow download and a stalled one tell apart, and each move to another node. It keeps 200 reads at most: the first 100 and the last 100, with a line that counts those left out. For example:

```text
This pod never ran: it was last seen downloading its image (2%).

Each read that changed its phase or progress, timed from its creation:
         0 s  allocating
        30 s  downloading 0%
  1 min 30 s  downloading 2%
  5 min 30 s  reallocated (node 2 of 4)
  5 min 40 s  allocating
       6 min  downloading 0%
       7 min  downloading 2%
```

A Runpod pod's file names its states in Runpod's words, without progress, and a pod given up for a slow host ends its history with `replaced (pod 2 of 4)`.

A pod that ran, then failed, is fetched as any other. Its file gives the same history after the gateway's log, under the same heading, ending with `running`.

On Runpod, the file then gets the pod's system log, the host's lifecycle stream, whether the pod ran or not, so that a slow start shows its pull ([stream pod logs](../../web/runpod/stream-pod-logs.md)):

1. The check asks `GET /v2/pods/{id}/logs?source=system&tail=500`, and reads the stream until it is idle for 2 seconds, or for 15 seconds at most, then closes it.
2. It leaves out each line that looks like it prints environment variables or a key (`NAME=`, `"NAME":`, or a key, token, secret, password or credentials followed by `=` or `:`), and counts them in a line: the pod's environment holds Runpod's pod-scoped key, which the check cannot hide, not knowing it.
3. It writes the others under the heading `--- Runpod's system log: its last lines (source=system) ---`, each with its time, scrubbed with the rest of the file. A log it cannot read writes one line that says why.
4. The `<check>.log` line adds `system_lines`, the lines kept, and the pull's lengths, `pull_start_s`, `pull_s` and `container_start_s`, where its lines give them ([on Runpod](#on-runpod)).

> [!WARNING]
> The artifact is public to anyone signed in to GitHub for its day, as the job's log is. Both sides scrub what they know as secret, and tests check that no file shows a secret of the fakes. A secret printed by an engine that neither side knows, such as a header of a request, would still show.

### What each check costs

What the maintainer's dispatches took, as the [plan](../../plans/2026-11-04-run-e2e-on-github-runners.md#progress) records them. Prices and room change: the check picks the cheapest GPU with room at the time.

| Check | Inputs | Time | Cost |
| --- | --- | --- | --- |
| The suite, every group | `check=suite` | `none` 54 min, `ollama` 24 min, `vllm` 8 min, `generators` not run yet, in parallel jobs | Nothing: a public repository's standard runners are free |
| `ollama` on Runpod | `check=pod pod-checks=ollama` | 1.5 min | $0.021, RTX 4090 on Secure Cloud |
| `vllm` on Runpod | `pod-checks=vllm` | 8 min to serve | $0.035, RTX A5000 on Secure Cloud |
| `unfit`, on either | `pod-checks=unfit` | Seconds | Nothing: refused before any pod. Before the estimate, its pod failed after 19 minutes, about $0.08 on Runpod's RTX A4000 |
| `blocked`, on either | `pod-checks=blocked` | Seconds | Nothing: no pod |
| `ollama` on Salad | `check=pod provider=salad` | 9 min to serve | At most $0.016, RTX 3080 Ti Laptop (16 GB) at High |
| `vllm` on Salad | `provider=salad pod-checks=vllm` | 13 min to serve | At most $0.021, the same class |
| `probe` on Salad | `provider=salad pod-checks=probe` | 30 s to 3.5 min | Nothing: no instance starts |
| `generate` on Runpod | `pod-checks=generate generate-kinds=image,video,speech,music,3d`, once per `vllm-swap` | 13 min (`sleep`) and 20 min (`restart`), on an L4 | $0.145 and $0.234 |
| `generate` with Ollama, on Salad, or at `default` | `generate-engine=ollama`, `provider=salad`, `generate-settings=default` | Not dispatched yet | At most 2 USD, or the dispatch's `max-usd` |

The Salad figures are upper bounds, measured before the check counted only the time Salad bills, which leaves out the minutes of allocation and download. A run never exceeds its cost cap: the check refuses a pod that its max minutes would take past it.

### What it prints

Only allowlisted values: times, memory, prices, statuses, the GPU type, engine, model, commit, the GPU type's availability, and pass or fail per check. Never a pod's ID, URL or environment, a token, a key, or a response's headers or body. Codeman's own log lines name pods, so none is printed.

- **Before each pod,** the `<check>.gpu` line gives the chosen GPU type, its `cloud`, price and catalog `availability` (`NONE`, `LOW`, `MEDIUM` or `HIGH`) and how many data centers have room, and counts the candidates: `eligible`, `no_room`, `missing` (unknown to the catalog, or not offered on that cloud) and `over_cap`. On Salad, a chosen GPU adds `classes`. Each `<check>.start` line repeats the GPU type it tried, with its `attempt`.
- **A failure** prints its kind and an HTTP status. A pod's start failure, such as the fit's, and the provider's own message, such as a refused creation's `detail`, print cleaned of every hidden value and URL, cut to 400 characters. A Salad message leaves out its path, which names the organization and the project.
- **A creation refused with 400** is `unavailable` when the catalog listed no room, and `fail` when it listed some: Runpod gives no capacity no code of its own, and a request that breaks a rule is a 400 too ([create a pod](../../web/runpod/create-a-pod.md#errors)). Runpod's own words for no room, "no instances available" or "no longer any instances available", stay `unavailable`: room can go between the catalog's answer and the creation.

In GitHub Actions (`GITHUB_ACTIONS=true`), each secret and identifier is masked with `::add-mask::` as soon as the run has it: the key first, with Salad's organization and project, which name the account (a value under 6 characters is never masked, since that would hide common words; no line prints them), each gateway's admin token before its pod is created, the run's token once Codeman gives it. A line that would show one is withheld whole.

```text
[pod-check] inputs result=pass provider=runpod gpu=auto community=true checks=ollama,vllm max_minutes=60 max_usd=2
[pod-check] gateway result=pass commit=0123456789abcdef0123456789abcdef01234567
[pod-check] ollama.gpu result=pass gpu="NVIDIA RTX A4000" cloud=community price_per_hour_usd=0.17 memory_gb=16 availability=HIGH data_centers=6 data_centers_with_room=2 candidates=16 eligible=5 no_room=1 missing=10 over_cap=0
[pod-check] ollama.start result=unavailable error=PodUnavailable http_status=400 message="Runpod created no pod with NVIDIA RTX A4000: Community Cloud: Runpod POST /pods failed with 400: Bad Request There are no longer any instances available with the requested specifications.." engine=ollama attempt=1 gpu="NVIDIA RTX A4000" cloud=community price_per_hour_usd=0.17 memory_gb=16 availability=HIGH data_centers=6 data_centers_with_room=2 pods=0
[pod-check] ollama.start result=pass engine=ollama model=qwen2.5:0.5b attempt=2 gpu="NVIDIA RTX A5000" cloud=community price_per_hour_usd=0.22 memory_gb=24 availability=MEDIUM data_centers=5 data_centers_with_room=1 create_s=2.1 provisioning_s=10 starting_s=150 replacements=0 gateway_s=160 serve_s=214.6
[pod-check] ollama.bootstrap result=pass node=v24.22.1 node_match=true gateway_sha256_match=true command=true image=true node_spec=true gateway_spec=true gateway_answered=true gateway_version=2
[pod-check] ollama.health result=pass http_status=200 ready=true
[pod-check] ollama.fit result=pass gpu_memory_gb=24 size_gb=1.2 vram_gb=1.2 context=32768 parallel=1 requested_parallel=1 source=search loads=1
[pod-check] ollama.chat result=pass http_status=200 answered=true completion_tokens=2 chat_s=0.6
[pod-check] ollama.end result=pass cost_usd=0.017 total_s=231.4
[pod-check] vllm.gpu ...
[pod-check] cleanup result=pass pods=2 leftover_pods=0
[pod-check] done result=pass total_s=812.9 pods_cost_usd=0.061
```

The figures above are an example, not a measure.

## Read a failure

A failing scenario prints what did not hold, the timeline's last 20 events and the report's path, such as:

```text
[e2e] FAIL happy-path/openrouter-to-done (95.2s)
  expect: i1: labels codeman:done
  - i1 lacks the label codeman:done; it has codeman, codeman:blocked.

  The timeline's last 20 events:
     90.1s  job        #1 Add a health route / code / Agent (code): failure
  ...
  The report: e2e/.out/happy-path/openrouter-to-done/
```

The report replaces the scenario's last one. A passing scenario leaves only `timeline.txt` and `jobs/`.

| File | Holds |
| --- | --- |
| `README.md` | The failure's message, and this list |
| `timeline.txt`, `timeline.json` | Every event, oldest first, with seconds since the start: `action`, `event`, `run`, `job`, `dispatch`, `pod`, `expect` |
| `jobs/` | Each job's log, as `<order>-run<id>-<job>.log` |
| `fakes/` | Each fake's lists, as `<fake>-<list>.json`: the requests it got, GitHub's events and dispatches, OpenRouter's keys, the model's turns |
| `store.json` | The store's documents, by path: the organizations' runs and events, and their pools' pods, board, batches and Serverless endpoints' runs |
| `engine.json` | Each live pod's gateway status, engine status, tee's view and last 300 log lines; a terminated pod's last status, read before its container was removed |
| `violations.json` | What the fakes refused: tokens they did not give, model requests no script covers |

To find the cause:

1. Read the failure's first lines. They name the check and what the fakes hold instead.
2. In `timeline.txt`, find the first job or run that did not end as expected.
3. Read that job's log in `jobs/`. Codeman's own messages say why it stopped.
4. Check `violations.json`. A violation fails the scenario at its end, even when every `expect` held.
5. For a request a fake answered badly, read `fakes/<fake>-requests.json`.

### Known bugs

A scenario tagged `known-bug` reproduces a bug of Codeman that is not fixed yet. Its file's first comment says what the bug is.

- It runs like any other, and is reported apart, at the summary's end: `reproduced` when it fails, as expected.
- Its failure does not fail the run. Its pass does, as `PASSES`: the bug looks fixed, so remove the tag.

## Under act

act 0.2.89 runs the smoke scenarios on Codeman's real templates and workflows, on success paths only: `pods/ollama-keep-and-release.act` and `security/set-env-in-agent-output.act`. They are the act variants of files that name both runners ([writing scenarios](scenarios.md#under-act)). act's audit is in [dependencies](../dependencies.md#act).

> [!WARNING]
> When no `GITHUB_TOKEN` secret is given, act injects the developer's real GitHub token into the jobs, from `gh auth token`. It also clones an action missing from its cache with that secret as the password, from github.com by default. The driver always passes a fake token, and its own env, secret and variable files, from an empty directory, in offline mode, with every pinned action checked in its cache before act starts.

### Run them

1. Install act 0.2.89 ([dependencies](../dependencies.md#act)). The runtime takes the first `act` on the `PATH`, or `CODEMAN_E2E_ACT`, and refuses another version.
2. Fill act's action cache, once:

   ```sh
   node e2e/runtime/act/fill-cache.ts
   ```

   It clones the four actions Codeman's workflows pin into `e2e/.out/act/actions/`, from github.com, anonymously: git runs with no user or system configuration, so no credential helper, and no prompt. `--from actions/checkout=<dir>` takes a local clone instead. Each clone is checked out at its pinned commit, and its `origin` is the fake GitHub's, as act requires of a cached action.
3. Run them:

   ```sh
   npm run test:e2e -- act
   ```

   The tag `act` selects every act scenario. On the plan's machine, `pods/ollama-keep-and-release.act` takes about 5.5 minutes and `security/set-env-in-agent-output.act` about 5, against 2.5 for the simulator's `security/set-env-in-agent-output`: act starts a container per job and copies the workspace and each action into it.

The runtime refuses, before it starts anything, a scenario under act that faults a job or `apply`, and stops a run when act's cache lacks a pinned action, naming the command above. It also stops when a Docker volume `act-toolcache` exists that it did not make: act mounts that volume on `/opt/hostedtoolcache` in every job, where it would hide the job image's Node. Remove it with `docker volume rm act-toolcache` if nothing of yours needs it.

### How the driver runs act

Each event, schedule and dispatch is one `act <event> --eventpath <payload>` invocation ([`e2e/runtime/act/`](../../../e2e/runtime/act/runner.ts)), on the repository's workflow files at the run's commit. The fake GitHub's dispatches, from a task's `next-run` or `gh workflow run`, become the next `act workflow_dispatch`, with their inputs.

| What | How |
| --- | --- |
| The token | `-s GITHUB_TOKEN=<the fake's token for the run>`, always. act's process gets a `PATH` with no `gh`, and a home, configuration, cache and temporary directory in `e2e/.out/act/`, with nothing of the runtime's environment |
| The files | `--env-file`, `--secret-file` and `--var-file`, JSON read as YAML, and the event, written outside the working directory, which act copies into every job. The working directory is a new temporary directory with `.github/workflows/` only; the driver refuses any other entry, such as `.env`, `.secrets`, `.vars`, `.input` or `.actrc` |
| The run | `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT` and `GITHUB_RUN_NUMBER` of the fake's run, and `GITHUB_REPOSITORY`, `GITHUB_REF` and `SHA_REF`, act's name for `github.sha` |
| GitHub | `--env` `GITHUB_SERVER_URL`, `GITHUB_API_URL` and `GITHUB_GRAPHQL_URL`, on `https://github-e2e.localhost` at its fixed address; the driver refuses any other host, and never passes `--github-instance`. `GH_HOST`, and `GH_ENTERPRISE_TOKEN` in the env file |
| Artifacts | The fake GitHub's artifact API: `ACTIONS_RESULTS_URL` and the run's runtime token. act's own artifact server never starts (no `--artifact-server-path`), its cache server neither (`--no-cache-server`), and both addresses are `127.0.0.1` |
| OIDC | `ACTIONS_ID_TOKEN_REQUEST_URL`, and a request token per invocation, with the run's claims |
| Actions | `--action-cache-path e2e/.out/act/actions/ --action-offline-mode`, every pin checked first; `--no-skip-checkout`, so `actions/checkout` runs against the fake |
| Codeman's workflows | The templates call `codenergy-dev/codeman/.github/workflows/<file>@<sha>`. act reads such a workflow from `<action cache>/<owner>-<repo>@<sha>/`, and clones it only when that directory is missing ([reusable_workflow.go](../../web/nektos/act-pkg-runner-reusable-workflow-go-at-4f41128.md)). The driver writes the files there from the fake, with `job.workflow_*` filled in (below), and removes them after the invocation. `--local-repository` would not help: it also needs the newer action cache, and fills in nothing ([root.go](../../web/nektos/act-cmd-root-go-at-4f41128.md)) |
| Codeman's action | The e2e bundle, `action.yml` and the files beside it are Codeman's repository on the fake GitHub, at the commit the templates pin: Codeman's workflows check it out, then `uses: ./.codeman/action` runs it |
| The jobs | `-P ubuntu-26.04=codeman-e2e-runner:local --pull=false --rm`, the jobs network, `--container-daemon-socket -`, and `--container-options` with `--init`, `SYS_ADMIN`, seccomp and AppArmor unconfined, the CA's volume, 3 GiB and the scenario's labels |
| The CA | act replaces the image's entry point, which installs the CA: `GIT_SSL_CAINFO` for git and `SSL_CERT_DIR` for `gh`; Node has `NODE_EXTRA_CA_CERTS` from the image |
| `RUNNER_TEMP` | `/tmp`, which `${{ runner.temp }}` is under act whatever `RUNNER_TEMP` says, so the workflows' artifact paths and Codeman's agree |
| One at a time | Invocations queue, so per repository too: act ignores `concurrency`. Before each, the driver makes a new `act-toolcache` volume, labeled as its own |
| act's notices | `ACT_DISABLE_VERSION_CHECK=1`, or act asks `api.nektosact.com` at each start |

### act's limits

Where act differs from GitHub in a way a scenario cannot avoid. Each is from act's source at 0.2.89, in `docs/web/nektos/`.

| act | On Codeman's workflows | So |
| --- | --- | --- |
| A failed job inside a reusable workflow stops the whole run | `release-pod`, `next-run` and every other `always()` job after a failed job never start | Failure scenarios run on the simulator only |
| A skipped job's outputs are their unevaluated text, such as `${{ steps.codeman.outputs.handle }}` ([expression.go](../../web/nektos/act-pkg-runner-expression-go-at-4f41128.md)) | A run that skips `open-key` would run `close-key` with that text as the handle; it fails, which stops the run. An idle node skips `open-key` | `close-key` also asks for `start`'s `works`, so an idle node skips it under act too. No scenario with decisions to answer runs under act: `happy-path/openrouter-to-done` stays on the simulator |
| It evaluates a job's `strategy.matrix` before its `if:` ([runner.go](../../web/nektos/act-pkg-runner-runner-go-at-4f41128.md)) | A run whose `select` is skipped, or picks nothing, leaves `tasks` unset: act stops with exit code 1, "Error while evaluating matrix", as it plans the `task` job | A run in which no job ran counts as skipped, as on GitHub; one where `select` ran then fails. The timeline keeps act's error |
| It ignores `permissions` | Every job of a run gets the one `GITHUB_TOKEN`, with the union of the jobs' permissions (`actions: write`, `contents: read`), and `GH_ENTERPRISE_TOKEN` in every step | `security/token-permissions` runs on the simulator only |
| No OIDC of its own | One request token per invocation, for every job | The driver names the first workflow of Codeman's the run's file calls, `select.yml`, as its `job_workflow_ref`, which the fake's attribute condition requires: every job that reaches the backend is Codeman's |
| Its `job` context has only `status`, `container` and `services` ([job_context.go](../../web/nektos/act-pkg-model-job-context-go-at-4f41128.md)) | Codeman's workflows read `job.workflow_repository`, `job.workflow_sha` and `job.workflow_ref` to check their commit and check it out | The driver writes their values into the copy of Codeman's workflows act reads |
| It ignores `concurrency` and `timeout-minutes` | Neither `codeman-select` nor a task's group queues or replaces a job. A task's `next-run` dispatches during the invocation, and the run it starts waits for the invocation's end | The driver runs one invocation at a time. The act scenarios have one task each: a task's next run starting while another task works, and the groups, are the simulator's to show (`parallel/short-task-goes-on`, `parallel/same-repository-twice`) |
| Its schema knows only `group` and `cancel-in-progress` in `concurrency` ([workflow_schema.json](../../web/nektos/act-pkg-schema-workflow-schema-json-at-4f41128.md)) | `queue: max` would stop every run with "Unknown Property queue" | The workflows keep GitHub's default queue |
| `${{ runner.temp }}` is `/tmp`, whatever `RUNNER_TEMP` says | The job's temporary files are in `/tmp`, not under the runner's work directory | The jail mounts a new `/tmp` for the agent, so it still sees none of them; the sandbox's own tests were not run under act |
| The workspace is the working directory's host path | Not `/home/runner/work/<repo>/<repo>` | – |
| `act-toolcache` is shared by the jobs of a run, and world-writable | What a job writes in `/opt/hostedtoolcache` reaches the run's later jobs; on GitHub each job has its own machine | A new volume per invocation keeps runs apart |
| Skipped jobs are logged at the debug level only | The report's `jobs/` holds the jobs that ran, and `act.log` per run with act's command and its own lines | – |

## How it works

```mermaid
flowchart LR
  scenario["Scenario YAML"] --> runtime["Runtime, on the host"]
  runtime -->|users' actions| github["Fake GitHub"]
  runtime -->|docker run, per job| job["Job container,<br/>e2e bundle"]
  job --> github
  job --> google["Fake OIDC, STS, IAM"]
  job --> firestore["Firestore emulator"]
  job --> openrouter["Fake OpenRouter"]
  job --> runpod["Fake Runpod"]
  openrouter --> llm["Scripted model"]
  runpod -->|create pod| runtime
  runtime -->|docker run| pod["Pod: gateway, tee, engine"]
  runpod -->|proxy| pod
  pod --> llm
  github -.->|dispatches, read by run and advance| runtime
```

1. `npm run test:e2e` ([`e2e/runtime/main.ts`](../../../e2e/runtime/main.ts)) loads and validates the scenarios, refuses an act scenario that faults a job, checks Docker's memory, and runs `npm run build:e2e`.
2. The session ([`session.ts`](../../../e2e/runtime/session.ts)) builds the images, runs `docker compose up --wait` with the profiles, and opens the pod launcher.
3. For each scenario, it builds the world on the fakes: users, Codeman's repository with its workflows, repositories with the templates pinned to it, the App, the Google side and the agent's script.
4. The scenario's actions run in order ([`run.ts`](../../../e2e/runtime/run.ts)). A `run` or an `advance` hands an event to the workflow simulator, or to act's driver ([under act](#under-act)), which runs each job in its own container on the internal jobs network. A cancelled or timed-out step's processes get SIGINT, then SIGTERM after 7.5 seconds, then SIGKILL 2.5 seconds later, as GitHub's runner sends them; the container stays, so the job's `always()` steps run.
5. A pod the fake Runpod or Salad creates goes to the launcher, which runs the local image its allowlist maps the official image to, with the pod's command, the bootstrap.
6. `expect`, `wait` and `advance` read the fakes and the store ([`expect.ts`](../../../e2e/runtime/expect.ts)). At the end, any violation fails the scenario, and a failure writes the report ([`report.ts`](../../../e2e/runtime/report.ts)).

Each job container gets `--init`, `SYS_ADMIN`, unconfined seccomp and AppArmor, as the [local runner](../local-actions.md#run-the-tests) does, and 3 GiB of memory. The fakes get 192 MiB each, the fake GitHub 384 MiB, and the emulator 1 GiB. No container gets the Docker socket.
