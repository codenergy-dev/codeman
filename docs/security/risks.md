# Risks

The real risks of running Codeman, and how to protect against each. Risks 1 to 7 go from most to least severe; risk 8 applies only to a [pool of organizations](../glossary.md#pool-of-organizations). Each risk says which repositories it applies to.

## Summary

Severity is the harm when the risk happens, with the templates as they are.

| # | Risk | Applies to | Severity | Bounded by | Main protection |
| --- | --- | --- | --- | --- | --- |
| [1](#1-code-the-agent-wrote-runs-with-the-repositorys-secrets) | Code the agent wrote runs in CI with the repository's secrets | Public and private | High | The secrets that workflows on `codeman/*` expose | Secrets in an Environment with required reviewers; reviewed pull requests |
| [2](#2-prompt-injection-through-what-the-agent-reads) | Prompt injection | Public and private; more on public | High | The pull request's review; the budgets | Issues in your own words; review |
| [3](#3-jobs-of-the-repositorys-own-run-outside-the-sandbox) | The repository's setup action, and jobs of its own in the pipeline | Repositories that name a setup action, or add jobs to their pipeline | High | What the job holds, or is given | A setup action that installs tools only, pinned; none of Codeman's secrets for your jobs |
| [4](#4-the-agent-can-send-its-task-key-out) | The task key or run token sent out | Public and private | Medium | What remains of the task's budget, until the run ends | Low budgets |
| [5](#5-results-of-accepted-workflows-reach-the-agent) | Accepted workflows' results reach the agent | Repositories that accept workflows | Medium | What the workflow writes to its logs and artifacts | Read the workflow before accepting it |
| [6](#6-the-agents-output-and-the-repositorys-code-leave-the-repository) | Output and code leave the repository | Logs: public; model provider: both | Medium | What the repository holds | A provider whose data policy you accept |
| [7](#7-codemans-own-code-and-dependencies) | Codeman's own code and dependencies | Public and private | Medium | The check against Codeman's `main`; pinning | A full SHA, checked before pinning; reviewed changes to the workflow files |
| [8](#8-a-pool-shares-one-app-key) | A pool shares one App key | Pools of organizations | High, for a pool | The pool's members and their installations | Pool only organizations you trust as your own |

## 1. Code the agent wrote runs with the repository's secrets

*Public and private repositories.*

Codeman commits to `codeman/*` branches, and opens a pull request from the same repository. Commits made with the App's token trigger workflows, so each commit runs the repository's `push` and `pull_request` workflows. Those get the repository's secrets without approval, because the pull request does not come from a fork.

The agent may change the scripts, tests and build files those workflows run. By default, the [change policy](../runs/changes.md#change-policy) protects only `.github/`, the harness configuration and agent instructions, besides `.codemanignore` and `.codeman/`, which it always protects. A manipulated agent can therefore make CI send out every secret its jobs expose. After a merge, the same code runs in every workflow of the default branch.

### How the agent's code reaches the secrets

```mermaid
flowchart TD
  change["The agent changes scripts, tests or build files<br/>outside the protected paths"] --> commit["apply commits to codeman/*<br/>with the App's token"]
  commit --> run["push and pull_request workflows run<br/>same repository: no approval"]
  run --> secrets["Their jobs get the secrets they reference"]
  secrets --> out["The agent's code can send them out"]
  commit --> merge["After a merge: the same code<br/>in every workflow of the default branch"]
  env["Secrets in an Environment<br/>with required reviewers"] -.->|"cuts"| secrets
  exclude["codeman/** excluded from<br/>workflows that use secrets"] -.->|"cuts"| run
  review["A reviewed pull request<br/>required on the default branch"] -.->|"cuts"| merge
```

### How to protect (risk 1)

- Expose no secrets to jobs that run on `codeman/*` branches. Keep secrets that deploy or publish in a GitHub Environment with required reviewers, and limit its deployment branches to the default branch. Alternatively, exclude `codeman/**` from workflows that use secrets.
- Codeman's own secrets are in the same repository. A workflow that runs on `codeman/*` branches and calls a reusable workflow with `secrets: inherit` passes it every secret the repository receives, Codeman's included ([reuse workflows](../web/github/reuse-workflows.md#passing-inputs-and-secrets-to-a-reusable-workflow)). Pass only the secrets it needs, by name.
- A `pull_request_target` workflow that checks out the pull request's code carries the same risk.
- Review Codeman's pull requests the way you would review code from an outside contributor, and add a ruleset that requires that review on the default branch.

## 2. Prompt injection through what the agent reads

*Public and private repositories; more exposure on public ones.*

The agent follows text it reads. Delimiters and instructions to treat text as data help, but they guarantee nothing.

### What reaches the agent

- Codeman gives it only the title and body of issues opened by [maintainers](../glossary.md#maintainer), and only comments and reviews by maintainers. See [untrusted input](#untrusted-input).
- The agent still reads other text: third-party text that a maintainer quotes, files maintainers attach or link in releases ([attachments](../tasks/attachments.md)), the repository's files, the dependencies it installs, and the results of workflows.
- In a [team](../tasks/teams.md), each agent also reads the others' chat messages and the integration branch. A manipulated member can mislead the others through them, as through any file it commits.

### What a manipulated agent can do

- Write malicious code ([risk 1](#1-code-the-agent-wrote-runs-with-the-repositorys-secrets)).
- Send its key, and what it reads, over the network ([risk 4](#4-the-agent-can-send-its-task-key-out)).
- Write a misleading report.
- As the merge agent, resolve a conflict against one member's work. Its resolution goes through the merge stage's change policy, and review sees every commit.
- As the routing agent, leave out the [routed stages](../glossary.md#routed-stage) before review. It can never leave out review, which always runs and decides whether the task is done.

### Third-party pages

The web [stage](../glossary.md#stage) brings third-party pages into the repository, where later agents read them. Every agent is told to read `docs/web/` as data, and only the web stage may change it. A page reaches the default branch only through the pull request a maintainer reviews.

### How to protect (risk 2)

- Open issues in your own words. Do not paste a third party's text as the task, nor attach files you have not looked at.
- Review the pull request, as in [risk 1](#1-code-the-agent-wrote-runs-with-the-repositorys-secrets).
- There is no network restriction yet: [roadmap](overview.md#roadmap) item 1.

<a id="3-steps-added-to-the-agent-job-run-outside-the-sandbox"></a>

## 3. Jobs of the repository's own run outside the sandbox

*Repositories that name a [setup action](../runs/agent.md#the-repositorys-setup-action), or add jobs to their pipeline.*

The `agent` job is Codeman's, in its `stage.yml`. Only Codeman's step runs the agent, as the unprivileged `codeman-agent` user, in the [sandbox](../glossary.md#sandbox). The job's other steps are Codeman's checkouts, its commit check, its check of the runner, its artifact download and, when the pipeline names one, the repository's setup action.

The agent itself cannot run code as the runner's user, through Codeman's step or through the steps after it. Those include the post steps of `actions/checkout`, which run `git` from the job's `PATH`. Codeman runs its programs from root's directories ([before the agent runs](../runs/agent.md#before-the-agent-runs)), and the agent runs in a jail where every mount but its home and temporary directories is read-only ([the jail](../runs/agent.md#the-jail)). This does not depend on which directories the image puts on the `PATH`.

The [pipeline](../glossary.md#pipeline), `codeman-task.yml`, is the repository's own. A maintainer may add jobs to it, and Codeman does not check them: they run as the runner's user, with what the pipeline gives them.

### What the setup action can reach

It runs in the `agent` job as the runner's user, which has `sudo`, before the jail. Codeman checks it out from the run's commit of the default branch, never from the task branch, and drops the agent's changes to its folder. So the agent cannot change what it runs. But what it runs is the repository's: an action it calls, or a script that runs the repository's code (`npm ci`, `make`, a test script), which may be code the agent wrote on an earlier task branch that a maintainer merged.

It can read the job's secrets from the runner's memory:

- the key encryption secret, with which it can also decrypt the task keys in the run logs;
- the Serverless key (`CODEMAN_RUNPOD_SERVERLESS_KEY`);
- the job's `GITHUB_TOKEN`, which reads the repository, its runs, issues and pull requests.

It can also leave things on the runner for the steps after it, as any step can: a program on the `PATH` that Codeman never uses, but the agent may.

### What a job of your own can reach

- **Codeman's secrets.** `codeman.yml` passes the pipeline every secret with `secrets: inherit`, so a job of the pipeline that references one gets it: the App's private key, the providers' keys, the key encryption secret.
- **Its token's permissions**, up to what `codeman.yml` grants the pipeline: `actions: write` among them. An `id-token: write` gets it no access to the backend: the [attribute condition](../glossary.md#attribute-condition) admits only Codeman's own workflows.
- **The agent's code.** A job that checks out the [task branch](../glossary.md#task-branch) and runs its code (`npm ci`, `make`, a test script) runs code the agent wrote, with whatever the job holds. A third-party action is code too, with the same reach.

### Hooks and run checks

A stage node's `before` and `after` hooks, and a `run` check's command, are the repository's code too, but Codeman runs them only in the agent's jail, as `codeman-agent`, with the agent's environment ([hooks](../tasks/checks-and-hooks.md#hooks)). They reach what the agent reaches: its working copy, the network, the run's model credential when they run in the agent job, and nothing of the job's secrets. A `run` check's job holds no secret and no OIDC token. Their output is quoted as untrusted wherever it goes, so it is one more path for [prompt injection](#2-prompt-injection-through-what-the-agent-reads): write hooks whose output you trust as much as the code they run.

### How to protect (risk 3)

- Make the setup action install tools only, such as `actions/setup-node`, each pinned to a full commit SHA, with the options that install the project's dependencies turned off. Leave installing dependencies and running scripts to the agent, inside the sandbox.
- Give your own jobs none of Codeman's secrets, and never pass them to another workflow or action.
- Give each job of your own only the permissions it needs, in its own `permissions`. The pipeline's top-level `permissions: {}` gives it none by default.
- Never check out the task branch and run its code in a job with secrets.
- Pin each action and called workflow to a full commit SHA.

## 4. The agent can send its task key out

*Public and private repositories.*

The agent's network is not restricted, and it holds its task key or [run token](../glossary.md#run-token).

### OpenRouter keys

A manipulated agent can send the key out, and spend it until the run ends and `close-key` disables it. The loss is bounded by the key's limit: what remains of the task's budget, never more than the monthly budget allows.

### Pod tokens

- The token opens the pod's gateway, which Runpod's proxy or Salad's Container Gateway makes public, until the run ends or its budget is spent. The [pod](../glossary.md#pod) costs the same whether the requests come from the agent or not.
- Tasks may share a pod, whether of one run or of several repositories of the pool. Each run's token then opens only its own run: its requests count in its own records and against its own limit. It cannot end, read or spend another task's run.
- A leaked token can still make the GPU busy, and so slow the other tasks' requests, until its own run ends or its budget is spent.
- The admin routes take only the token that the GPU account's key derives.

### Serverless tokens

On Serverless, the gateway listens only on the runner's loopback.

### Generator tools

The [generator tools](../tasks/generator-tools.md) run outside the jail, in Codeman's step, and the agent reaches them only through a Unix socket.

- **The agent's own credential.** On the agent's instance, the tools use the task key or run token the agent already holds, so they expose nothing new. A manipulated agent can spend the run's budget through them, as through its own requests, up to the same limit. A video costs far more than a chat request.
- **A [tool's pod's](../inference/pods.md#a-tools-pod) run token** is new, and never enters the jail: `open-key` passes it encrypted, and the agent job masks it and gives it only to the tools' server ([secrets](secrets.md#a-tools-pods-run-token)).
- **The origin check.** On OpenRouter, the tools send the task key only over HTTPS to `openrouter.ai` or a subdomain. A polling or download URL elsewhere fails the call, and a redirect elsewhere is followed without the key.
- **Signed URLs** open OpenRouter's media without a key. The tools download them themselves, and no answer to the agent and no log line carries them.
- **Files.** A tool writes only where `apply` would keep the change, as the agent, in a jail of its own, without following a link at the path. It reads its source images as the agent too.

### How to protect (risk 4)

Keep `task-budget` and `monthly-budget` low. [Roadmap](overview.md#roadmap) item 1 would close the channel.

## 5. Results of accepted workflows reach the agent

*Public and private repositories.*

When the agent waits for a workflow, Codeman gives the agent that workflow's results: the end of each failed job's log, and its artifacts. See [on-demand workflows](../runs/changes.md#on-demand-workflows). Accepted workflows run with the secrets they reference. GitHub masks registered secrets in logs, but not in artifacts, and not when a secret is transformed, for example base64-encoded.

### How to protect (risk 5)

Before `/codeman accept-workflows`, check that the workflow takes its secrets from an Environment, and writes none of them to its logs or artifacts.

## 6. The agent's output and the repository's code leave the repository

*Logs: public repositories. Model provider: both.*

### Run logs

The agent job logs what the agent does, and run logs are public on public repositories. The task key is masked. Anything else the agent prints appears in the log.

### The model provider

The repository's code, issues and comments go to the model provider through OpenRouter, or, with self-hosted inference, to a container on Runpod or Salad.

The [generator tools'](../tasks/generator-tools.md) prompts and source images go to their generator. On OpenRouter, the media it makes stays in OpenRouter's storage for up to 24 hours, and video is not eligible for zero data retention ([OpenRouter's generators](../inference/openrouter.md#their-output)).

### Self-hosted inference

- Codeman creates pods only on the [kinds of host](../settings/providers.md#hosts) that `hosts` allows: by default `secure`, Runpod's certified data centers. A Serverless endpoint runs where the maintainer who created it chose.
- With `community`, the pod runs on a machine that a third party owns: Runpod's Community Cloud, or any of Salad's on-demand GPUs, which are consumer PCs. The repository's code, the issues and every request of the agent are decrypted there, in the pod's memory. Salad isolates the container in a virtual machine and watches for intrusion, but says its network does not suit sensitive data ([security on SaladCloud](../web/salad/security-trust-on-saladcloud.md)).
- Only the settings files set `hosts`, so a task's command cannot widen where the code goes.
- A pod's gateway is public behind Runpod's proxy or Salad's Container Gateway, and serves only whoever holds the run's token. Ollama's and vLLM's own ports stay inside the pod.
- A pod's environment holds no secret: hashes and public values. A Salad pod holds no key at all, since Salad's only key reaches its user's whole account; it ends by exiting.
- A pod's gateway keeps the last lines the pod printed, which the provider's console also shows, and serves them only to the admin token, with each secret it holds replaced ([the pod's log](../inference/pods.md#the-pods-log)). Codeman's jobs never fetch them. Only Codeman's own [pod check](../development/e2e/suite.md#the-pods-logs) does, on its own pods, and uploads them, scrubbed again, as an artifact of its public run, kept 1 day.
- A pod downloads Node.js and its gateway at start, each checked by its SHA-256 ([what a pod starts from](#what-a-pod-starts-from)).
- A vLLM pod downloads its model from Hugging Face. Before creating it, Codeman asks Hugging Face's API whether the model is public, without a token; the request carries only the model's ID.
- vLLM's usage statistics are turned off. Its arguments that run a model repository's code (`trust-remote-code`), load plugins, or send the cache, traces or requests elsewhere are refused ([vLLM settings](../settings/vllm.md#refused-keys)).

### How to protect (risk 6)

- Keep secrets out of the repository, as you would anyway.
- On private repositories, choose a model and provider whose data policy you accept. OpenRouter's privacy settings can restrict providers.
- Name an OpenRouter generator only after reading its terms: its output is subject to OpenRouter's and the model provider's.
- With Serverless, choose Secure Cloud data centers.
- Leave `hosts` at its default, `[secure]`, on private repositories, unless their code may go to third parties' machines.

## 7. Codeman's own code and dependencies

*Public and private repositories.*

The workflow runs Codeman, third-party actions and the OpenCode [harness](../glossary.md#harness) with the permissions of [secrets](secrets.md#permissions-each-job-requests).

### Pinned dependencies

- The repository's workflow files pin Codeman's workflows to a full commit SHA: [Codeman's commit](../glossary.md#codemans-commit). Each job that runs Codeman checks it out at that commit, after a check of it (below).
- Codeman's workflows pin every other action to a full commit SHA.
- OpenCode is pinned to a version, and checked against its npm integrity hash.
- Each engine's official image is pinned by digest, and Node.js for pods by SHA-256.
- `open-key` checks the engine's and Node.js's releases on every run on a pod, and a block stops the run ([release policy](release-policy.md)).
- A pod's [generators](../glossary.md#generator) are pinned by SHA-256 in Codeman's manifest and locks: Python, every wheel, the weights and TripoSR's code. `open-key` checks the wheels' whole tree with the release policy ([a group's generators](release-policy.md#a-groups-generators)).

See [dependencies](../development/dependencies.md).

### What a pod starts from

A pod starts from its engine's official image, then downloads what Codeman adds to it. These are the hosts that takes:

| Who | Reaches | For | What makes it trusted |
| --- | --- | --- | --- |
| Runpod or Salad | Docker Hub | The engine's image | Its index digest, pinned in the catalog |
| The pod's bootstrap | `nodejs.org` | Node.js's linux-x64 tarball | Its SHA-256, pinned in the catalog |
| The pod's bootstrap | `raw.githubusercontent.com` | `dist/gateway.js` at the action's commit | Its SHA-256, computed by `open-key` from its own copy |
| `open-key` | `api.osv.dev` | The releases' advisories | It sends only package names, versions and advisory IDs, with no key |
| `open-key`, for a pod with generators | `pypi.org`, `download.pytorch.org` | Each wheel's upload time and SHA-256 | It sends only package names and versions, with no key |
| The pod's gateway, for its generators | `raw.githubusercontent.com` | Codeman's generators manifest and locks, at the action's commit, and TripoSR's code | The manifest's SHA-256, in the pod's environment; every other file's, in the manifest or a lock |
| The pod's gateway, for its generators | `github.com` | Python, from python-build-standalone | Its SHA-256, in the manifest |
| The pod's gateway, for its generators | `files.pythonhosted.org`, `download-r2.pytorch.org` | The families' wheels | Their SHA-256, in the locks |
| The pod's gateway, for its generators | `huggingface.co`, and the storage it redirects to | The weights, and BiRefNet's code | Their SHA-256, in the manifest |

- **Nothing runs unchecked.** A failed download or a SHA-256 that differs exits before anything downloaded runs. The SHA-256, not TLS, is what makes each file trusted.
- **What the images hold.** An engine's image is its publisher's: Codeman scans it when pinning, and accepts some findings with their reasons ([audit log](../development/dependencies.md#audit-log)). A later finding in its packages shows only at the next scan.
- **An outage can stop runs.** Without OSV.dev, and with no passing check of the last 24 hours, runs on pods stop, at no cost ([release policy](release-policy.md#when-osvdev-does-not-answer)).
- **A `pod-image` is yours.** The release policy does not check an image that input names ([an image of your own](../settings/pod-engines.md#an-image-of-your-own)).

### What runs the generators

A pod's [generator server](../inference/generator-server.md#security) runs code from the downloads above, so:

- **Offline.** It makes no network request: models load from the pod's disk, with safetensors, or with `weights_only=True` for the pickles of TripoSR and VoxCPM2.
- **No remote code.** TripoSR's package and BiRefNet's `birefnet.py` are imported as Codeman's own modules, after a check of their SHA-256 against the manifest, never with `trust_remote_code`.
- **FFmpeg apart.** The H.264, Opus and MP3 encoder, imageio-ffmpeg's GPL program, runs as a separate process fed through a pipe, with no environment but `PATH`. The server never loads it.
- **Reached by the gateway alone.** The server has no authentication of its own. It listens on a Unix socket only its user can open, and the gateway authorizes each job with the run's token.
- **A bare environment.** Python, pip and the servers get `PATH`, `HOME`, the libraries' path and NVIDIA's variables, never the pod's own, such as Runpod's key.
- **vLLM's development routes stay inside.** A vLLM group's pod runs vLLM with `VLLM_SERVER_DEV_MODE=1` for its sleep mode ([vLLM's sleep](../inference/pods.md#vllms-sleep)). vLLM listens on the loopback, and the gateway forwards only completions and `GET /v1/models` to it, so `/sleep`, `/wake_up` and the other development routes never leave the pod.

### The commit check

Each job that runs Codeman, before its checkout, checks the commit of its own workflow, which GitHub gives it as `job.workflow_sha` ([Codeman's commit](../runs/runs-and-jobs.md#codemans-commit)):

- Its workflow must be `codenergy-dev/codeman`'s, at a full SHA.
- A pin by tag or branch lets the code change without a change to the files: the job warns.
- GitHub also serves its forks' commits under Codeman's name. So the step asks GitHub to compare the commit with `main`, and the answer must be `behind` or `identical`.
- In `stage.yml` and `settle`, the commit must be the one `select` ran: one commit per run. `select` also refuses a pipeline whose nodes pin another ([what Codeman enforces](../tasks/pipeline.md#what-codeman-enforces-and-what-it-teaches)).

```text
GET /repos/codenergy-dev/codeman/compare/main...<sha>
```

```mermaid
flowchart LR
  pin["uses: codenergy-dev/codeman/<br/>.github/workflows/...@SHA"] --> own{"job.workflow_repository<br/>is codenergy-dev/codeman?"}
  own -->|"no"| fail["The job fails"]
  own -->|"yes"| compare{"compare main...SHA:<br/>behind or identical?"}
  compare -->|"no: ahead, diverged or not found"| fail
  compare -->|"yes"| same{"stage.yml: the commit<br/>select ran?"}
  same -->|"no"| fail
  same -->|"yes"| run["Check out codenergy-dev/codeman<br/>at the SHA, and run it"]
```

> [!WARNING]
> The check runs inside the workflow it checks. It catches a commit pinned by mistake, such as one copied from a fork's pull request. But a fork's commit could leave the check out of its workflows, which would then run with every secret the pipeline passes them, and reach the backend. Check a commit before you pin it: `gh api repos/codenergy-dev/codeman/compare/main...<sha> --jq .status` prints `behind` or `identical` for a commit of `main`.

### Who chooses the commit

The workflow files on the default branch name it, so **whoever can change them chooses which commit of Codeman's workflows runs with its secrets**, and could pin a fork's commit. The decision was made in the [umbrella plan for the task pipeline](../plans/2026-11-29-declare-the-task-pipeline.md) (decision 2).

- A change to the files is a commit to the default branch: it is in the repository's history, and goes through a pull request when the branch requires one.
- Such a person could already read Codeman's secrets, with a workflow of their own on any branch ([who can read Codeman's secrets](overview.md#who-can-read-codemans-secrets)).
- A repository variable no longer moves Codeman's commit: `CODEMAN_COMMIT_SHA` is gone ([upgrading](../installation/upgrading.md#codemans-workflows-pinned-by-sha)).

### How to protect (risk 7)

- Pin Codeman's workflows by full SHA, the same commit in `codeman.yml` and `codeman-task.yml`. Check that it is on Codeman's `main` before pinning it, and read Codeman's changes before moving to a newer commit.
- Require reviewed pull requests on the default branch, so that a change to the workflow files is read before it runs.
- Name a `pod-image` only by digest, and only when you audited that image.
- Give write access to the repositories that run Codeman, and to every repository of a pool that receives Codeman's secrets, only to people you would trust with all of those secrets. Write access is access to them ([who can read Codeman's secrets](overview.md#who-can-read-codemans-secrets)).

## 8. A pool shares one App key

*Pools of organizations only.*

A [pool of organizations](../runs/batches.md#pools) installs one App, made public so each organization can install it by its link. The same private key is in each organization's secrets. The choice is decision 6 of the [plan for GPU batches across repositories](../plans/2026-10-13-gpu-batches-across-repositories.md).

### What the App's key reaches

- **A stranger who installs the App gains nothing.** Without the private key they mint no token. Codeman never acts on owners outside its pool: it mints tokens only for the members its organization's `pool` names and that declare the same pool, and it never lists the App's installations.
- **Whoever holds the key reaches a stranger's installation too**, with the App's permissions. Codeman ignores it, but a person with the key does not have to. The App's owner sees every installation in the App's settings, and can suspend any of them.
- **A leaked key reaches every installation**, the pool's and any stranger's.

### A pool is mutual trust

- Anyone with write access to a repository of any member that receives the key can read it, with a workflow on any branch ([who can read Codeman's secrets](overview.md#who-can-read-codemans-secrets)).
- So they reach every member's installed repositories with the App's permissions, which already include Contents and Workflows write. Inside one organization this was already true.
- A pool's members also read each other's ready tasks' numbers and stages on the board, and each other's runs' costs in the backend. These hold no secret.
- The backend's attribute condition, which lists the pool's owner IDs, is the boundary of what reaches the board, the batches and the registry.

### The dispatch job

- `dispatch` holds the key only to mint a token for one repository of the pool, other than its own, limited to `actions: write` and `metadata: read`.
- The token action revokes that token when the job ends ([create-github-app-token](../web/github/create-github-app-token.md#how-it-works)).
- The job checks out nothing, runs no Codeman step, and has no OIDC token.
- Actions write also lets that token cancel, re-run and delete runs, and disable workflows, of that repository, for one hour at most.

### Why one public App

The alternative considered was one private App per organization, with each key also in the other organizations' secrets. It gives the same trust, with more upkeep.

### How to protect (risk 8)

- Pool only organizations whose maintainers you trust as your own.
- Check the App's installations from time to time, and suspend any you do not know.
- If the key leaks, rotate it: an App may hold several keys, so add one and delete the leaked one. Suspend installations while doing so.

## Untrusted input

Repositories may be public, so text from people who are not maintainers is untrusted, and so is everything the agent produces. A [maintainer](../glossary.md#maintainer) is a user with write access to the repository; see [commands](../tasks/commands.md).

| Input | Reaches the agent when | Otherwise |
| --- | --- | --- |
| An issue's title and body | A maintainer opened the issue. The agent reads them as its task, and whoever opened the issue can edit them at any time | Codeman leaves the labeled issue alone, also when a bot or a deleted account opened it. Nothing from it reaches the agent, and its [status comment](../glossary.md#status-comment) says how to go on: a maintainer opens a new issue in their own words |
| Comments and reviews | Their author is a maintainer | Dropped before anything reads them |

How Codeman handles the text it passes on:

| Text | Handling |
| --- | --- |
| Issue text in the agent's task file | Marked as data, and wrapped in markers with a random nonce |
| Untrusted text written to a log | Collapsed to one line or prefixed, so it cannot inject workflow commands such as `::add-mask::` |
| Text the agent writes on issues and pull requests | Rendered as safe Markdown; see [status and run comments](../tasks/comments.md#status-and-run-comments) |
| A team member's chat message, for the other agents | Fenced, marked as untrusted text from that agent, at most 4,000 characters without control characters ([the chat](../tasks/teams.md#the-chat)) |
| A team's commit messages and merge resolutions | Checked by `apply` before any commit: one to 4,000 characters, a first line of at most 72, no conflict marker, and the change policy ([what lands on the task branch](../tasks/teams.md#what-lands-on-the-task-branch)) |
