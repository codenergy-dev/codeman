# The e2e fakes

This page is for whoever changes the [end-to-end suite's](suite.md) fakes, or debugs a scenario through them: what each one stands for, how the runtime drives it, and how the scripted model and the tee answer the agent. Each fake is Node's built-ins only, under [`e2e/fakes/`](../../../e2e/fakes/main.ts), with tests that `npm test` runs without Docker.

## The services

The Compose file, [`e2e/infra/compose.yaml`](../../../e2e/infra/compose.yaml), runs each fake as a service of one image, with `node e2e/fakes/main.ts <name>`.

| Service | Stands for | Jobs and pods reach it at |
| --- | --- | --- |
| `github` | GitHub's REST and GraphQL APIs, git over HTTPS, the artifact service, App and `GITHUB_TOKEN` tokens; raw.githubusercontent.com, for the gateway a pod downloads | `https://github-e2e.localhost`, at a fixed address; `https://raw.githubusercontent.com` |
| `google` | GitHub's OIDC issuer, Google's STS and IAM Credentials | `http://google:8080` |
| `openrouter` | OpenRouter's management API, its models' records, its inference API for OpenCode, and its generators' catalogs and jobs for the tools | `http://openrouter:8080` |
| `runpod` | Runpod's REST API, the pods' proxy, and the Serverless queues | `http://runpod:8080`; a pod at `/pods/{id}/{port}` |
| `salad` | Salad's API for GPU classes and container groups, and the groups' Container Gateway | `http://salad:8080`; a group at `/pods/{name}/{port}` |
| `llm` | The scripted model, behind OpenRouter, the Serverless queues and the tee | `http://llm:8080` |
| `npm` | The npm registry, for OpenCode's tarballs only | `http://npm:8080` |
| `huggingface` | Hugging Face's Hub, for the model information and `config.json` only | `http://huggingface:8080` |
| `osv` | OSV.dev's API, for `open-key`'s release policy | `http://osv:8080` |
| `nodejs` | nodejs.org's download server, for the Node.js a pod's bootstrap downloads | `https://nodejs.org` |
| `mirror` | PyPI's JSON API, PyTorch's index, files.pythonhosted.org, download-r2.pytorch.org and github.com's downloads; for pods, huggingface.co's files: what a group's pod downloads for its generators, and what `open-key` reads of their wheels | `http://mirror:8080`, through the e2e build's redirects |
| `firestore` | Firestore, as Google's emulator with Codeman's rules | `http://firestore:8080` |

- **The fake Hub** serves `GET /api/models/{namespace}/{name}`, which Codeman calls before it creates a vLLM pod, and a model's `config.json` at `main`, which gives a profile's kind ([`huggingface.ts`](../../../e2e/fakes/huggingface/huggingface.ts)). Its models come from the `codeman-e2e-hf` volume, mounted read-only, in [the client's cache layout](../../web/hugging-face/understand-caching.md): each file's size and hash from its blob. Without the `vllm` profile the volume is empty, and every model answers 401, as the Hub does for a missing one. Its unit tests use `models.json`, the pinned model as the seeded volume gives it.
- **The mirror** ([`mirror.ts`](../../../e2e/fakes/mirror/mirror.ts)) serves the `codeman-e2e-generators` volume, read-only: each file by its URL's path, a PyPI release as `GET /pypi/{name}/{version}/json` with its locked files only, and a page of PyTorch's index as `GET /whl/{variant}/{name}/`, each with the SHA-256 and upload time the real index gave. Without the `generators` profile the volume is empty, and every path answers 404.
  - **`seed-generators`** fills it once from the real hosts, on the egress network ([`seed.ts`](../../../e2e/fakes/mirror/seed.ts)): Python, both families' `cpu` wheels, the e2e models' files, VoxCPM2's configuration and tokenizer, and TripoSR's sources, each kept only when its SHA-256 is the one of Codeman's manifest or lock; and the indexes' pages of every locked wheel, of both variants, since `open-key` checks both. Nothing it downloads runs, and a filled volume makes no request.
  - **`seed-tiny-voxcpm2`** then runs without a network: it installs the diffusers family's `cpu` wheels offline by their SHA-256, makes the tiny random VoxCPM2 with `generators/server/tiny_voxcpm2.py` and seed 0, and writes the **e2e manifest**: Codeman's Python and families, TripoSR's sources on github.com's paths, and the e2e generators, the tiny FLUX.2 klein and Wan, `codeman-e2e/tiny-random-voxcpm2`, `codeman-e2e/fake-music` (no files: the server's `--fake music`), TripoSR and BiRefNet.
  - **The session** puts the e2e manifest and Codeman's locks in Codeman's checkout and in its repository on the fake GitHub, so `open-key` and the pod read the same files.
- **Kinds in the e2e build:** the fake OpenRouter's record of a model of its generators' catalogs gives that kind's API in `endpoints`; of every other model, a language model's, on chat completions. Without a fake of Ollama's registry, every Ollama model is a language model.
- **The fake OpenRouter's generators** ([`generators.ts`](../../../e2e/fakes/openrouter/generators.ts)) serve what the [tools](../../tasks/generator-tools.md) call, in the shapes of `docs/web/openrouter/`:

  | Route | Answers |
  | --- | --- |
  | `GET /api/v1/images/models`, `/videos/models`, `/audio/speech/models` | The public catalogs, one model each: `e2e/painter` (generates and edits), `e2e/director` (4 or 8 seconds, 480p or 720p, from a first frame) and `e2e/narrator` (MP3 or PCM) |
  | `POST /api/v1/images/jobs`, `/videos`, `/audio/speech/jobs` | `202` with the job and its `polling_url`, after the body is checked against the model's entry |
  | `GET` of each `polling_url` | `pending` or `in_progress`, then the job's end: an image's signed `urls` and `usage.cost`, speech's signed `url`, a video's `unsigned_urls`, signed `urls` and `usage.cost` |
  | `GET /api/v1/videos/{id}/content` | The video, with the job's key; `404` before it completes |
  | `GET /signed/{token}` | A completed job's result, without a key |

  - **Each job is billed to its key** when it completes, as a request; one that fails, is cancelled or expires is not.
  - **A video holds** its cost against its key's limit from its submission to its end; the limit counts the holds for every request of the key, chat included. A spent key's job answers `403` with `limit_source` `openrouter_key_limit`, and a video whose hold the limit cannot cover `402`.
  - **URLs:** polling, download and signed URLs are on `https://openrouter.ai`, which the e2e build sends to the fake, so the tools' origin check holds. OpenRouter's signed links are on its storage's hosts; the fake's carry no key either.
  - **The media** are a pixel, an empty MP4 or a silent frame, each a valid file of the format asked: WebP, PNG or JPEG for images, MP3 or WAV for speech, else PCM.
  - **How a job ends** is the kind's plan: by default completed at the first poll for images (US$ 0.04) and speech (US$ 0.01), and at the second for a video (US$ 0.40, its hold). A scenario sets another with `world.openrouter.jobs`, such as a cost of `remaining`, which spends what remains of the key's limit.
- **The fake Salad** answers one organization and one project, `e2e-salad/codeman`, which the world's `CODEMAN_SALAD_ORGANIZATION` and `CODEMAN_SALAD_PROJECT` name, with the `Salad-Api-Key` of the world's `CODEMAN_SALAD_API_KEY` ([`salad.ts`](../../../e2e/fakes/salad/salad.ts)). Its classes are two community ones, `RTX 4090 (24 GB)` and `RTX 3090 (24 GB)`, and a secure one, `RTX PRO 6000 (96 GB)`, at Salad's prices by priority. A group is `pending`, then `deploying` while its container starts, then `running`; it has its `networking.dns` once it runs. A deleted group answers 404, and its container is stopped. It lists no instances, so Codeman cannot tell when it began or stopped billing a group, and counts each one from its creation to its deletion. Its errors are problem details.
- **The fake Runpod's errors** are Runpod's problems, `application/problem+json`: 400 for a GPU without capacity, 402 under the `low-balance` fault, 422 for a body outside the contract ([create a pod](../../web/runpod/create-a-pod.md#errors)).
- **The fake GitHub's permissions** follow [GitHub's table](../../web/github/permissions-required-for-github-apps.md): one pull request reads with Contents or Pull requests, an issue with Issues alone. Where the table lists Issues and Pull requests as alternatives, as for an issue's labels and comments, the fake takes Pull requests only on a pull request.
- **The fake GitHub** serves HTTPS under a `*.localhost` name, which `@actions/artifact` requires. A test CA signs its certificate, made once and kept in a volume while valid. Node, git and `gh` in the job image trust it.
- **The fake Google's** token is `owner`, which the emulator takes as an admin, past the rules. A job that skips the token path is refused.
- **The npm cache** is filled once by `seed-npm`, which checks each tarball against OpenCode's pinned integrity. Codeman checks it again on download.
- **The fake OSV.dev** answers `POST /v1/querybatch` and `GET /v1/vulns/{id}` from the records it holds ([`osv.ts`](../../../e2e/fakes/osv/osv.ts)): by default, those OSV.dev gave for the catalog's releases on 2026-10-30, `src/inference/osv-fixtures.json` and `records.json` beside it, the Ollama records that `docs/web/osv/ollama-*.md` describe. So Ollama 0.40.10 has its 9 advisories, which the catalog's exceptions accept, and vLLM 0.32.0 and Node.js have none. A scenario adds records with `world.osv` ([the world](scenarios.md#the-rest-of-the-world)); a reset drops them.
- **The fake nodejs.org** serves only `NODE_RELEASE`'s tarball, at its path under `/dist/` ([`nodejs.ts`](../../../e2e/fakes/nodejs/nodejs.ts)). `seed-node` fills its volume once in the pod profiles, and keeps a file only when its SHA-256 is `NODE_RELEASE`'s; the bootstrap checks it again. Without a pod profile, the file answers 404.
- **raw.githubusercontent.com** is the fake GitHub under that name: a public repository's file at a commit, as `text/plain`, without a redirect ([`raw.ts`](../../../e2e/fakes/github/raw.ts)). The runtime commits the e2e bundle's `dist/gateway.js` to Codeman's repository there, and the job's checkout of Codeman holds the same file and a `.git/HEAD` with that commit, so the gateway's URL and SHA-256 that `open-key` gives a pod match what the pod downloads.
- **HTTPS under real names.** The jobs network gives the fake GitHub and the fake nodejs.org the names `raw.githubusercontent.com` and `nodejs.org` as aliases, so a pod's bootstrap downloads its real URLs. The session's certificate names both hosts; the e2e pod images add its CA to their system's store at start, for `curl` or `openssl`, and Node.js reads it from `NODE_EXTRA_CA_CERTS`.

### Networks

```mermaid
flowchart LR
  subgraph jobs["jobs network, internal"]
    job["Jobs"]
    pod["Pods"]
    fakes["Fakes and emulator"]
  end
  host["Runtime, on the host"] -->|control network, 127.0.0.1 ports| fakes
  fakes -.-> internet["Internet"]
  seeds["Seed services"] -->|egress network| internet
```

| Network | Joined by | Reaches |
| --- | --- | --- |
| `codeman-e2e-jobs`, internal | Jobs, pods, the fakes, the emulator | Only each other: no internet |
| `codeman-e2e-control` | The fakes, the emulator | Their ports, published on `127.0.0.1` for the runtime |
| `codeman-e2e-egress` | The seed services, but `seed-tiny-voxcpm2`, which has no network | The registries, once; for `seed-generators`, pypi.org, files.pythonhosted.org, download.pytorch.org, download-r2.pytorch.org, github.com and its release downloads, raw.githubusercontent.com, and huggingface.co with its file storage |

## Control API

Each fake has a control API under `/_fake/`, for the runtime only. When `CODEMAN_E2E_CONTROL_TOKEN` is set, as the runtime sets it, each call needs it as a bearer token, so a job cannot drive the fakes.

Every fake has these routes:

| Route | Does |
| --- | --- |
| `GET /_fake/requests` | The requests it got, oldest first. Control calls are not logged |
| `DELETE /_fake/requests` | Forgets them |
| `POST /_fake/faults` | Adds an HTTP fault: `{ path, method, status, body, delayMs, drop, times }` |
| `DELETE /_fake/faults` | Clears the faults |
| `POST /_fake/reset` | A fresh state, before each scenario |

### Control routes

Each fake's own routes are under `/_fake/<fake>/`.

| Fake | Routes |
| --- | --- |
| `github` | `POST users`, `orgs`, `repos` (with `files` and their `submodules`, gitlinks by path), `apps`, `installations`, `tokens` (with the `job` that asks); `GET` and `PATCH tokens`; `PUT repos/{owner}/{repo}/collaborators/{login}`; `POST act`, a user's action; `runs`, `jobs`, `artifacts` and `PUT runs/{id}/groups`, a job's place in a job-level concurrency group, for the simulator and act's driver; `GET events`, `dispatches`, `runs` (each with its event, status, conclusion and concurrency group), `violations`, `repos/{owner}/{repo}/issues` |
| `google` | `PUT setup`, the provider, service accounts and condition; `POST runs`, a run's OIDC request token; `PUT faults` |
| `openrouter` | `GET keys`, with each key's shown `usage` and real spend; `PUT keys/{hash}/usage`; `PUT credits`, the account's credits until the next reset; `PUT lags`; `POST settle`; `PUT prices`; `PUT completions`; `GET generations`, each billed request; `PUT jobs/{kind}`, how the next jobs of `image`, `video` or `speech` end, `{ outcome, polls, cost, hold?, error? }`; `GET jobs`, each generator's job with its key's hash, status, polls, cost and hold |
| `runpod` | `GET pods`, terminated ones included, with each one's env, `cost` and `billing` (`running`, or `stopped` once it exited or was terminated); `POST pods/{id}/{action}`; `PUT setup`; `GET` and `PATCH catalog`; `PUT endpoints/{id}` and its `workers`; `GET jobs`, the Serverless jobs; `GET endpoints/{id}/cost`; `PUT faults`, `{ podStart, lowBalance, holdQueues, podAgeMs }`, where `podAgeMs` dates the pods created from then on, and their billing, that far back. The setup's shapes refuse unknown keys |
| `salad` | `GET groups`, deleted ones included, with each one's env, `gpu`, `host`, `priority`, `restartPolicy`, `replicas`, `networking`, `deleted` and `deletedAt`; `PUT setup`, `{ keys, organization, project, classes }` |
| `osv` | `PUT records`, `{ records }`, OSV records added to or replacing the default ones by ID; `GET records` |
| `llm` | `PUT scripts/{scenario}`, `GET scripts`, `DELETE scripts/{scenario}`; `GET turns`, each request and what it was taken for; `GET violations`, the requests no script covered |

The `fakes` check of a scenario reads these lists ([checks](scenarios.md#the-fakes-lists)).

- **GitHub's events** carry the payload a job gets at `GITHUB_EVENT_PATH`.
- **GitHub's tokens** (`GET tokens`) are every token it gave, never their values: `kind` (`installation` or `job`), `job`, the template's job that asked for it as `<workflow file>/<job id>` (such as `codeman.yml/select`, or `e2e/runtime` for the runtime's own reads), `run`, `repositories`, `scopes` (its permissions as sorted `name=level`), `revoked` and `expiresAt`. The simulator names the job when it makes a job's `GITHUB_TOKEN`, and after its emulated `create-github-app-token` gets an App token (`PATCH tokens`, `{ token, job }`).
- **GitHub's requests** note their caller as `token`: the same `kind`, `job`, `run` and `scopes`; `app` with the App's slug for an App's JWT; or `anonymous`. With each request's `status`, a scenario checks that no job got a 403.
- **Its violations** are calls with a token it did not give, or beyond a token's permissions.
- **OpenRouter's lags:** a key's usage and analytics show a request only after their lag, as OpenRouter's do. The key's limit applies to what it really spent.

## The scripted model

The `llm` fake answers the agent as an OpenAI-compatible server, from the scenario's `agent:` section ([the agent's script](scenarios.md#the-agents-script)).

`open-issue` adds a marker to the issue's body, which reaches the agent through its task file:

```text
<!-- codeman-e2e scenario=happy-path/openrouter-plan-only issue=i1 -->
```

No gateway passes a token upstream, so the model tells a request's place from its content alone:

| What | From |
| --- | --- |
| The scenario and the issue | The marker |
| The stage | The task file's first heading |
| The round | The nonce of the task file's quoted blocks, new for each run of the stage |
| The fix pass | The last user message is Codeman's fix prompt, which always starts the same way |
| The notice | The last user message is Codeman's notice, which always starts the same way |
| The wrap-up | The last user message is Codeman's wrap-up prompt, which always starts the same way. Its task file has the round's nonce, so it is the same round |
| The turn | The tool results since the last user message |

The first turn of a new session reads the task file: the agent's, and a wrap-up's when the harness cannot resume a session. A resumed session already holds it, so the fix pass, the notice and a resumed wrap-up play their first step at once. A notice the round does not script lets the round's own steps go on where the notice interrupted them. OpenCode's title request gets a title.

## The tee

Each e2e pod image runs the tee on the engine's port: 11434 for Ollama, 8000 for vLLM, with a Node.js of its own, off the `PATH`. A wrapper moves the real engine one port up. Then the image's entry point runs the pod's command, the bootstrap, which downloads Node.js and the e2e build's `gateway.js` from the fakes and runs the gateway, as on a real pod.

| Request | The tee |
| --- | --- |
| The agent's chat | Sends the engine a short fixed prompt, with `temperature: 0` and `max_tokens` 8. Once the engine's reply ends, returns the scripted reply |
| Other chat, such as the gateway's tool-call probe | Passes it to the engine unchanged |
| Ollama's `GET /api/ps` | Rewrites `size_vram` against a virtual VRAM: the pod's `CODEMAN_GPU_MEMORY_GB` |
| Ollama's `POST /api/pull` | Answers from the engine's `/api/tags`, without a registry |
| Any other route | Passes it unchanged |

With `TEE_MEET_ISSUES` (the scenario's `world.runpod.tee.meet`, which the launcher passes), the tee holds each agent's turn, one whose issue the scripted model tells, before the engine, until turns of that many issues are held; it then sends them to the engine at once, and holds nothing more. A turn held `TEE_MEET_TIMEOUT_MS` (2 minutes by default) goes on alone. Agents start seconds apart, each once its `open-key` sees the pod serve, and a turn takes about a second at the engine, so without it two tasks' agents may never meet there. A held turn's record has `heldMs`, and its engine start is when the hold ended; a turn that goes on at once has none.

So the engine's concurrency, the context split between seats and the engine's settings are real, and the [fit](../../glossary.md#fit) searches on Ollama's real sizes. A real prompt on a CPU would take minutes, and one past vLLM's 8,192 tokens would be refused ([spike 0.1](../../plans/2026-10-20-end-to-end-test-suite.md#01-results)).

> [!NOTE]
> Ollama's pull needs the registry even for a model it has, and the gateway's pull has no timeout. Without the tee's answer, an offline pod fails at once or hangs.

Its inspection API, under `/_fake/tee/` on port 9091 and on the engine's port:

- `GET /requests`: each chat request, what the model took it for, and when the engine started and ended it, so a scenario can count how many were at the engine at once;
- `DELETE /requests`;
- `GET /runners`: the engine's runner processes in the pod, from `/proc`: Ollama's `llama-server`, with its arguments, its context (`-c`, all its parallel requests together) and its parallel requests (`-np`);
- `GET /slots`: the runners' slots, from llama-server's `/slots`, each with its context; and `busiest`, the most slots that processed at once. The tee samples them every 100 ms while agents' requests are at the engine, since Ollama queues requests beyond its slots, which the tee cannot tell from running ones. In a vLLM pod (`CODEMAN_ENGINE=vllm`), it samples vLLM's `/metrics` instead: `busiest` is the most requests `vllm:num_requests_running` gave, and `waiting` the most `vllm:num_requests_waiting` gave;
- `PUT /vram` `{ bytes }`: the virtual VRAM, or `null` to pass `/api/ps` unchanged.

## The pod launcher

No container gets the Docker socket. When the fake Runpod creates a pod, or the fake Salad a container group, it calls the runtime's launcher, on the host, behind a token of the session ([`launcher.ts`](../../../e2e/runtime/launcher.ts)).

1. The launcher maps the pod's image to a local e2e image, by the allowlist of [`e2e/infra/pod-images.ts`](../../../e2e/infra/pod-images.ts): the engines' official images of `ENGINE_RELEASES`, by digest. Any other image is refused, Codeman's own pod images and the `pod-image` input's included. The local images are those official images with the tee, and vLLM's CPU image of the same release for its CUDA one.
2. It runs the container with `docker run --init` on the jobs network, with the pod's environment and command, the tee's options of the scenario (`world.runpod.tee`), the session's CA, and its model's volume, read-only. The command, Runpod's `entrypoint` and `cmd` or Salad's `command`, goes as the arguments of the image's entry point, which starts the tee, then runs it. A vLLM pod also gets 1 GiB of `/dev/shm`, as a Runpod pod has more than Docker's default of 64 MiB: vLLM's CPU engine allocates 160 MiB there at its start, and fails without it.
3. The fake Runpod's proxy, or the fake Salad's Container Gateway, forwards `/pods/{id}/{port}` to the container.
4. A terminated pod's container is removed, after the runtime reads its engine's state, which the `engine` check then gives for that pod ([checks](scenarios.md#checks)). Every container of a scenario goes when the scenario ends.
