---
status: completed
created_at: 2026-10-29T10:26:49-03:00
updated_at: 2026-11-27T20:40:00-03:00
commit: 1bdf038
---

# Add Salad pods

## Goal

A `salad-pod` provider serves a task's model on a GPU rented by the hour from SaladCloud, as `runpod-pod` does on Runpod: Codeman creates a one-replica container group running its pod image, shares it among the pool's tasks on the same settings, and deletes it when no lease holds it. Both pod providers gain two settings: `hosts`, the kinds of host a pod may run on (Secure by default, Community when allowed), and `priority`.

## Context

### What Salad offers on demand

SaladCloud's Container Engine runs a container image on a GPU, billed per second at a price per GPU class and priority ([pricing](https://salad.com/pricing/)). What matters to Codeman:

| Topic | Salad | Runpod pods today |
| --- | --- | --- |
| Hosts | **Community Cloud only**: crowd-sourced consumer PCs (RTX 3060 to 5090, 8 to 32 GB) in 190+ countries, under Windows with WSL2 and Hyper-V. Salad Dedicated (RTX PRO 6000) is reserved by contract, not on demand | Secure Cloud only: Runpod's data centers ([decision 6 of the self-hosted inference plan](2026-10-02-self-hosted-inference.md)) |
| Unit | A container group: image, resources, GPU class UUIDs, replica count, priority, restart policy, Container Gateway | A pod |
| Price | Per GPU class and priority (`high`, `medium`, `low`, `batch`), listed by `GET /organizations/{org}/gpu-classes`. vCPU and RAM are included. RTX 4090 at high: US$ 0.44/h from 2026-11-01 | Per GPU type, Secure Cloud |
| Billed | Only while an instance runs: allocation and image download are free | From creation |
| Interruptions | A node can go offline at any time; below `high`, other workloads preempt instances. A replacement starts on another node with an empty disk | Rare |
| Public URL | Container Gateway: `networking.dns`, HTTPS only, the app must listen on IPv6 (`::`), 100 s without a response fails a request, optional auth by the account key | Runpod's proxy, 100 s timeout |
| Self-termination | No scoped key: the API key is the user's and reaches every organization and project they can. IMDS (`169.254.169.254`) can reallocate, recreate or restart the instance, but not stop or delete its group | A pod-scoped key in `RUNPOD_API_KEY` |
| Restart policy | `always`, `on_failure`, `never`. An exit with 0 may restart on the same node; a non-zero exit blocks the node and reallocates. What `never` does on exit is not documented | Not applicable |
| Billing API | **None**: usage is only in the Portal | `GET /v2/billing`, by hour and by pod |
| Hard cap | Prepaid credits; at US$ 0 usage stops "as soon as possible", and overage is invoiced the next month | Prepaid; at US$ 0 pods stop |
| CUDA | Set by the Windows host's driver; the API cannot filter by it | `minCudaVersion` |
| GPU memory | Not a field of `GpuClass`; only in its name, such as `RTX 4090 (24 GB)`, minus a part Windows reserves | `memory` in the catalog |
| API | `https://api.salad.com/api/public`, `Salad-Api-Key` header, 240 requests a minute per key, errors sometimes as HTML | REST v2, Bearer key |
| Docs license | [CC-BY-4.0](https://github.com/SaladTechnologies/salad-cloud-docs): pages can be copied in full | None: own words |

Each fact is recorded in [`docs/web/salad/`](../web/salad/), and Runpod's Community Cloud in [choose a pod](../web/runpod/choose-a-pod.md) and [Runpod's REST API](../web/runpod/runpod-rest-api.md) (step 1). Two facts come from what the pages leave out: Salad has no billing API (no path in its OpenAPI document, and usage only in the Portal: [billing](../web/salad/billing.md)), and no field filters hosts by CUDA ([create a container group](../web/salad/create-container-group.md)).

### What changes in Codeman

- `GpuProvider` (`src/inference/gpu.ts`) is meant for several adapters, but has one. Three of its parts assume Runpod: `url(id, port)` is computed from the ID, while Salad gives the URL (`networking.dns`) in the group; `billing` and `billedHours` assume a billing API; the gateway's self-termination (`src/gateway/main.ts`) uses Runpod's pod key.
- `gpuProvider(account, key)` (`src/inference/index.ts`) and the key jobs read one GPU key, `gpu-key`. Salad needs its key plus an organization and a project name, and a task may mix both providers through [profiles](../settings/profiles.md).
- The pod gateway listens on `0.0.0.0`; the Container Gateway reaches it over IPv6.
- Changing the gateway changes both pod images, which are published from `main` by `.github/workflows/pod-image.yml` and pinned by digest in `src/inference/images.ts`.
- Adding inputs to the templates bumps the [template version](../development/guide.md#template-version), which [upgrading](../installation/upgrading.md) must name.

### Risks

- **The repository's code goes to a stranger's PC.** Every prompt, with the code and issues the agent reads, is decrypted inside a container on a consumer machine. Salad isolates it with Hyper-V, watches for host intrusion and rates nodes, and says its network is not a fit for sensitive data ([security](https://salad.com/security/)). The host's owner still controls the hardware. This is what decision 6 of the self-hosted inference plan refused for Runpod's Community Cloud.
- **An orphan group bills until someone deletes it**, since the container cannot delete its own group.
- **Costs are estimates only**, never reconciled with a bill.
- **A pod can vanish mid-task** when its node disconnects; its replacement starts empty.

## Decisions

### 1. Untrusted hosts

| Option | Trade-off |
| --- | --- |
| A. Add `salad-pod`, refused unless the settings also set `community-hosts: allow`, only in the organization's or the repository's settings file (not by `/codeman set` nor a manual run's inputs). Security docs state the risk | Each organization or repository chooses it knowingly; a task cannot switch a private repository to it. One more setting |
| B. Add `salad-pod` with no extra setting; only the docs warn | Simplest, but choosing the provider silently sends code to third-party hosts, against the rule of decision 6 |
| C. Do not add on-demand Salad; only Salad Dedicated's `secure` classes, by contract | Keeps decision 6, but it is not on demand nor hourly, which is the request |

**Recommendation:** A.

**Answer (2026-10-29):** a list instead of a switch: `hosts`, the kinds of host a pod may run on, `[secure]` by default, such as `[secure, community]`. It applies to both pod providers, so it also opens Runpod's Community Cloud when set:

| Provider | `secure` | `community` |
| --- | --- | --- |
| `runpod-pod` | Secure Cloud (today's only choice) | Community Cloud |
| `salad-pod` | GPU classes of type `secure` (Salad Dedicated, by contract) | GPU classes of type `community` |

This replaces decision 6 of the self-hosted inference plan with a setting whose default keeps it. Where `hosts` may be set, and how a list of both picks a host, is decision 9.

### 2. The provider's settings

| Option | Trade-off |
| --- | --- |
| A. `salad-pod`, with `gpu` (required: one GPU class name, such as `"RTX 4090 (24 GB)"`, resolved to its UUID), `pod-reuse`, `engine` and its block, like `runpod-pod`. Priority fixed at `high` | Same settings as Runpod pods. `high` is never preempted by other workloads, so a pod is lost only when its node disconnects |
| B. As A, plus `priority` (`high` by default, or `medium`, `low`, `batch`) | Up to 64% cheaper, but a preempted pod loses its runs mid-task, and lowering the priority of a running group waits an hour |
| C. As A, but `gpu` takes several classes | Allocates faster; the price is the dearest class's and the fit the smallest's, and the pod settings hash grows |

**Recommendation:** A. B and C can follow once a pod's loss is handled better than failing its tasks.

**Answer (2026-10-29):** A, plus a `priority` setting on both pod providers, whose default is the provider's highest, as documented:

| Provider | Values | Default |
| --- | --- | --- |
| `salad-pod` | `high`, `medium`, `low`, `batch` | `high` |
| `runpod-pod` | `on-demand` | `on-demand` |

Runpod's REST API v2 offers no interruptible (spot) pods: `CreatePodRequest` has no such field, and its pricing page no longer lists them. So `runpod-pod` takes only `on-demand` until Runpod offers another. A preempted pod fails its tasks as a failed pod does, which the docs state for priorities below the highest.

### 3. Engines

| Option | Trade-off |
| --- | --- |
| A. Ollama and vLLM | Same as Runpod, but vLLM's image needs CUDA 13.0, which Salad cannot filter for, its image is 9 GB compressed for residential downloads, and its shared memory must be set |
| B. Ollama only, vLLM in a later plan after a live test | Smaller first step; tasks that need vLLM's batching stay on Runpod |

**Recommendation:** B.

**Answer (2026-10-29):** A. Since a host's CUDA cannot be chosen, the pod's gateway checks the driver's CUDA version before it starts vLLM, and reports a failed start that names it.

### 4. Ending a pod

| Option | Trade-off |
| --- | --- |
| A. Create groups with `restart_policy: never`; the gateway exits where it terminates a pod today; the key jobs and the sweep delete groups through the API. Step 2 checks first that an exit with `never` stops the instance without a reallocation | No credential on the host. Should the check fail, the plan becomes `blocked` and this decision is reviewed |
| B. Give the container the account key | Refused: the host's owner could read a key that reaches the whole Salad account |

**Recommendation:** A.

**Answer (2026-10-29):** A. With decision 8, what `never` does is checked live after the plan, in the handover. Until then, a gateway that starts past its start limit, as a reallocated one would, exits at once, and `open-key`'s sweep deletes groups no registry pod holds.

### 5. Cost and budgets

| Option | Trade-off |
| --- | --- |
| A. A run's cost is the pod's time at the listed `high` price, from the group's creation, split as on Runpod. The `salad` account is not hourly: the organization's month counts Codeman's ledger only. The prepaid balance is the hard cap | Overcounts the free image download, so a budget never undercounts. No reconciliation, since Salad has no billing API |
| B. As A, but from the instance's first `running` state | Closer to Salad's bill, but it needs the instance's history, and a reallocation restarts it |

**Recommendation:** A.

**Answer (2026-10-29):** A.

**Answered again (2026-11-24):** B, with A as the fallback. The pod check showed that Salad's instances give it cheaply: the `running` instance's `update_time` is when billing started, and the allocation and download it leaves out took 3 to 13 minutes per pod. When the instance's time cannot be read, or the instance moved to another node, the cost is A's. Budgets keep counting A while a run is open, so they never undercount (step 10).

**Answered again (2026-11-27):** B, with A as the fallback, now while the run is open too: its gateway counts its limit from the instance's start of `running`, and a pod that ended itself has its life end at its instance's stop. See the [plan to count Salad pods as Salad bills them](2026-11-27-count-salad-pods-as-salad-bills-them.md), which the live test of 2026-11-26 led to.

### 6. Credentials

| Option | Trade-off |
| --- | --- |
| A. A secret `CODEMAN_SALAD_API_KEY` (input `salad-key`) and two variables, `CODEMAN_SALAD_ORGANIZATION` and `CODEMAN_SALAD_PROJECT` (inputs `salad-organization`, `salad-project`), in the key jobs. The installation page asks for a Salad user that only belongs to Codeman's organization | Mirrors Runpod; a template version bump. The key cannot be scoped further: a dedicated user is the only limit |
| B. One secret holding `organization/project/key` | No new variables, but a format to parse and a key mixed with public names |

**Recommendation:** A.

**Answer (2026-10-29):** A.

### 7. Tests

| Option | Trade-off |
| --- | --- |
| A. Unit tests of the adapter on a fake `fetch`, plus a fake Salad in `e2e/fakes/` reusing the fake Runpod's launcher, and one scenario: a task on `salad-pod` from its label to its end | Covers the lifecycle where bugs hide: the URL known after creation, the exit, the delete, the sweep |
| B. Unit tests only | Less work; the flow is covered only by the live test |

**Recommendation:** A.

**Answer (2026-10-29):** A.

### 8. Paid resources and publishing

The steps below need the responsible person's authorization, each once:

- **A live probe** before the adapter: a CPU-only container group (about US$ 0.01 an hour) on their Salad account, with their key, for under an hour.
- **Publishing the pod images:** pushing the gateway's change to `main`, which runs the image workflow.
- **A live test:** one task with a small model on a cheap GPU class at `high`, under US$ 1.

**Recommendation:** authorize all three; without the probe, decision 4 rests on an assumption.

**Answer (2026-10-29):** none during the plan. Once it is completed, the responsible person pushes, publishes the images and tests live; what does not work as expected reopens the plan. So the adapter is written from the documentation alone, and what it could not confirm is the [handover](#handover) checklist (step 9).

### 9. Where `hosts` is set, and how a list picks a host

| Option | Trade-off |
| --- | --- |
| A. Only in the organization's and the repository's settings files, at the top level and in profiles, not by `/codeman set` nor a manual run's inputs, as `concurrency` is. The list's order is a preference: Codeman creates the pod on the first kind that offers the GPU with room, then the next. Its cost is the rate the provider bills the pod (Runpod's `cost`), not a list price. The list is part of the [pod settings](../glossary.md#pod-settings) | A task cannot send a private repository's code to third-party hosts. `[community, secure]` prefers the cheaper hosts, `[secure, community]` the safer ones |
| B. In every layer, task commands included | A maintainer can try Community Cloud on one task, but any task command can then widen where code goes |

**Recommendation:** A. On Salad each GPU class has one type, so `hosts` only allows or refuses the class `gpu` names.

**Answer (2026-10-29):** A.

## Steps

Each step ends with `npm run check` passing (lint, types, tests and the build, `dist/` committed rebuilt), and is one commit.

1. **Record the documentation.** Copy in full (CC-BY-4.0) into `docs/web/salad/` the Salad pages this plan relies on, its OpenAPI operations included, with a tool page `docs/web/tools/salad.md`; add the Runpod pages on Community Cloud that are missing. Done when each fact in Context points to a recorded page.
2. **Generalize the GPU interfaces and the gateway.** A pod carries its URL, known once it is created; billing is optional; how a pod ends itself is the provider's (Runpod's pod key, or exiting); the gateway listens on `::`, which serves IPv4 too; `gpuProvider` takes an account's settings, not one key; before it starts vLLM, the gateway reads the driver's CUDA version and fails the start, naming it, when it is older than vLLM's image needs. Done when Runpod behaves as before and every test passes.
3. **Add `hosts` and `priority` to `runpod-pod`** (decisions 1, 2, 9). `hosts` is read only from the settings files, at the top level and in profiles; a `/codeman set` or a manual run's input that sets it is refused. The Runpod adapter creates the pod on the first kind of the list whose hosts have room (`cloud: SECURE` or `COMMUNITY`), and a run's cost uses the pod's billed `cost`. Both settings join the pod settings hash. Done when the defaults leave today's pods and their hash unchanged, and tests cover a Community pod and the refused commands.
4. **Write the Salad adapter**, `src/inference/salad.ts`, with unit tests on a fake `fetch`: the GPU class by name, refused when its type is not in `hosts`; its price at the priority; its memory from its name; create (one replica, the priority, `restart_policy: never`, the Container Gateway without auth on the gateway's port, the disk, the shared memory vLLM needs); get, list by environment, delete (`404` is not an error), status mapping from the group's and its instance's states; no billing. Done when its tests pass.
5. **Add the provider** `salad-pod` and the account `salad` (not hourly) to the registry, with the inputs `salad-key`, `salad-organization` and `salad-project` in `action.yml`, the secret and variables in the templates, and the template version bump (decision 6). A run on an image whose gateway cannot serve on Salad stops before any group is created, as Ollama settings do today. Done when settings checks, key jobs and template tests pass.
6. **Cost Salad pods** as decision 5 says, in `close-key`, the spend table and the organization's month. Done when tests show a Salad run's estimate, with no billing read.
7. **Test end to end** (decision 7): a fake Salad in `e2e/fakes/salad/` that runs pods with the fake Runpod's launcher, and a scenario of one task on `salad-pod` from its label to its end, its group deleted. Done when the suite passes.
8. **Document it:** `docs/installation/salad.md`; providers, self-hosted inference, pods, spend and budget pages; `hosts` and `priority` in the settings reference; security risks and secrets, with decision 6 of the self-hosted inference plan now a default; glossary; upgrading, with the template version; the docs index. Done when the docs test passes and no page says pods are only Runpod's or only on Secure Cloud.
9. **Write the handover**, below: what the responsible person does after the plan, and what to check live. Done when it lists every assumption the adapter makes that the docs did not settle.
10. **Cost Salad pods from their instance's `running` state** (decision 5, answered again). The adapter reads the pod's instances with its state, and a run's cost and the spend table count from the `running` instance's `update_time` to the pod's end; A when it cannot tell. Done when tests show both, and the [spend](../budget/budget.md) and [Salad](../installation/salad.md) pages say so. Done: `79b9890` and `d7b4813`.
    - The adapter keeps what it saw of each group's instances in one process (`NodeWatch`, moved from the pod check into `src/inference/salad.ts`), and tells when Salad began billing a group through `PodHost.billedSince`: the `running` instance's `update_time`, on one machine; undefined when no instance runs, the pod moved, or the time is unreadable. Runpod has no `billedSince`.
    - The run that creates a pod records that time in its handle (`billedFrom`) once the pod serves; the maintainer approved this field of the handle on 2026-11-24. `close` and `release-pod` count the run and the pod's life from it while Salad still tells the same time, else from the creation. A pod that never served counts from when it ran, as the creating run saw it, else from its creation.
    - An open run's limit and reservation still count from the creation, so an open run never counts less than Salad bills. Runs that join a pod another run created, shared pods' shares, which the gateway counts from each run's start, and pods a sweep terminates count as before.

## Handover

The code is complete, but `salad-pod` does not run yet: every pinned pod image is listed in `IMAGES_BEFORE_SALAD` (`src/inference/images.ts`), so `salad-pod` refuses them until new images are pinned. Runpod pods keep running on the pinned images.

### 1. Publish and pin the images

1. Push `main`. Its commits change `dist/gateway.js`, so `.github/workflows/pod-image.yml` publishes `codeman-ollama` and `codeman-vllm`.
2. Pin both digests in `POD_IMAGES`, following [Pin the digests](../development/guide.md#pin-the-digests). Leave `IMAGES_BEFORE_SALAD` as it is: the images the new digests replace are already in it, and the new ones must not be added.
3. Push the pinning commit. A Runpod task on the new images confirms that steps 2 and 3 changed nothing there: the gateway now listens on `::`, and checks CUDA before vLLM.

- **Pinned on 2026-10-29.** The images built from `4c376d5` are pinned in `POD_IMAGES`: `codeman-ollama@sha256:80d94429681906e1a3e21c8ccb4e722ee2f1ac4d0a552dedbbff213b93fb2a72` and `codeman-vllm@sha256:3475904197578a12c30e61ae59041cb0cb0898cec0482e85368a214963f306b7` ([audit log](../development/dependencies.md#audit-log)). `salad-pod` now serves on them.

### 2. Test live on Salad

Use a dedicated Salad user, an organization with a few dollars of credits, and a repository whose code may leave for third-party hosts ([Salad installation](../installation/salad.md)). Set `hosts: [community]`, `gpu` to one of the cheapest classes, by its name as `GET /organizations/{org}/gpu-classes` lists it, and the model `qwen2.5:0.5b`.

During and after one task, check each assumption the adapter makes that the documentation did not settle:

| # | Assumption | Where it matters | How to check |
| --- | --- | --- | --- |
| 1 | With `restart_policy: never`, a container that exits, with 0 or not, is neither restarted nor reallocated. Salad's docs describe only the default ([managing deployments](../web/salad/managing-deployments.md)) | A pod that ends itself (decision 4); else an orphan bills until the next sweep | Let a kept pod idle past 15 minutes: the group stops, and its System Events show no new instance |
| 2 | `DELETE` removes a running group without a stop first | `close-key`, `release-pod`, the sweep | After the task, the group is gone from the Portal and the list |
| 3 | `networking.dns` is a bare host name, known soon after creation, served over HTTPS on 443 | The pod's URL, read until it answers | `open-key` reaches `/health` |
| 4 | `GET` and the list return `container.environment_variables` with their values | The orphan sweep finds Codeman's groups by their environment | Leave a group behind (cancel a job mid-run): the next `open-key` deletes it |
| 5 | The list is not paginated, at most 100 groups | The sweep misses groups past 100 in the project | Keep Codeman's project for Codeman only |
| 6 | A group reads `running`, with `running_count` above 0, only once its instance is up | When `open-key` starts polling the gateway | `open-key`'s log |
| 7 | A group whose instance exited reads `succeeded` or `stopped` | The pod counts as stopped | The group's status after assumption 1's check |
| 8 | The GPU classes' prices are USD per hour | Every cost and budget | Compare the run's cost with the Portal's usage for the hour |
| 9 | 8 vCPU and 32 GB of RAM, kept within each class's bounds, fit most nodes | How fast a group is allocated | Time from creation to `running` |
| 10 | 8 GB of `/dev/shm` is enough for vLLM on one GPU | vLLM pods | One `engine: vllm` task, with `Qwen/Qwen2.5-0.5B-Instruct` |
| 11 | A Salad class of type `secure` is a Salad Dedicated class; none of Salad's pages says so outright | `hosts: [secure]`, the default | Only with a Dedicated contract |
| 12 | `nvidia-smi` is on the `PATH`, or in `/usr/lib/wsl/lib` under WSL2 | vLLM's CUDA check; unread, the start goes on | The pod's log names the driver's CUDA |
| 13 | Codeman's polling stays within 240 requests a minute per key | Several tasks at once | No `429` in the key jobs' logs |

Also compare the task's spend row with Salad's Portal: the row is an estimate from the group's creation, so it should be a little above the bill (decision 5).

### What the pod check found (2026-11-24)

The pod check on Salad ([e2e plan](2026-11-04-run-e2e-on-github-runners.md#progress)) created real groups from this adapter, which reopened this plan:

- **Salad refused every group whose command ran `curl` or `wget` right after `;`,** with a bare 400: its security filters, which [its page on commands](../web/salad/specifying-a-command.md#commands-security-filters-can-reject) documented on 2026-11-13. `f01aa55` puts them on their own lines in the bootstrap, and `commandProblems` refuses such a command before any pod.
- **Confirmed:** assumption 2 (`DELETE` removes a running group), 3 (the Container Gateway's address answers over HTTPS), 6 (`running` only with the instance up), 9 (8 vCPU and 32 GB were allocated within seconds to minutes), 10 (vLLM serves with 8 GB of `/dev/shm`) and 12 (vLLM's CUDA check passed on a community host).
- **Still for the live test:** assumptions 1, 4, 5, 7, 8, 11 and 13, and the comparison of a task's spend with Salad's Portal.

### 3. When something differs

Reopen this plan (`status: in progress`), record what Salad did beside its assumption, and fix the adapter. If assumption 1 fails, decision 4 is reviewed first, since an orphan would bill until a sweep finds it.

## Out of scope

- Contracting Salad Dedicated: `hosts: [secure]` uses its classes when an organization has them, but no test covers them.
- `hosts` on `runpod-serverless`: an endpoint's cloud is set in Runpod's console and cannot be read ([the self-hosted inference plan](2026-10-02-self-hosted-inference.md)).
- Salad's AI Gateway (pay per token, like OpenRouter), job queues and inference endpoints.
- Several GPU classes per pod.
- Restricting the countries a pod may run in (`country_codes`).
- Surviving a node's loss: its tasks fail as a failed pod's do.
