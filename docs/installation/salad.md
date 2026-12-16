# Self-hosted inference on Salad

Instead of OpenRouter, Codeman can serve the model itself on consumer GPUs rented by the hour from [Salad](https://salad.com). This page sets up the `salad-pod` [inference provider](../glossary.md#inference-provider): a [pod](../glossary.md#pod) Codeman creates for the task, as a Salad container group of one replica.

`salad-pod` takes its own settings ([providers](../settings/providers.md#salad-pod)). How pods are shared, held and ended is in [pods](../inference/pods.md), and how Salad compares with Runpod in [self-hosted inference](../inference/self-hosted.md#at-a-glance).

> [!WARNING]
> Salad's on-demand GPUs are all consumer PCs that third parties own ([Salad's overview](../web/salad/salad-container-engine-overview-how-saladcloud-works.md)). The repository's code, its issues and every request of the agent are decrypted on them. Use `salad-pod` only for repositories whose code may go there ([risks](../security/risks.md#self-hosted-inference)).

You need:

- a Codeman installation with its [backend](setup.md#4-set-up-the-backend);
- a Salad user, organization and project for Codeman only, with prepaid credits ([the account](#the-account));
- the secret `CODEMAN_SALAD_API_KEY`, the user's key;
- the variables `CODEMAN_SALAD_ORGANIZATION` and `CODEMAN_SALAD_PROJECT`;
- the encryption secret, `CODEMAN_KEY_ENCRYPTION_SECRET`, as with OpenRouter;
- a version of Codeman whose [pinned pod images](../glossary.md#pinned-pod-image) serve on Salad ([pod images](#pod-images)).

OpenRouter's management key is not needed then, unless a [profile](mixing-providers.md) uses OpenRouter. Where each secret goes is in [secrets](../security/secrets.md#salad-api-key).

## The account

1. **Create a Salad user for Codeman only**, and an organization and a project in [Salad's portal](https://portal.salad.com).
   - Salad's API key belongs to the user, not to the organization: it reaches every organization and project the user belongs to ([using the API](../web/salad/using-the-api.md)). A user that belongs only to Codeman's organization is the only way to limit what the key reaches.
   - The organization's repositories share it, or those of the organizations of its [pool](../glossary.md#pool-of-organizations) ([pools](../runs/batches.md#pools)).
2. **Add prepaid credits**, about the organization's monthly budget, and leave auto recharge off ([billing](../web/salad/billing.md)).
   - At a balance of US$ 0, Salad shuts usage down "as soon as possible", and invoices what ran past the balance at the start of the next month. So the credits cap what Codeman spends there, give or take that delay.
   - Salad has no billing API: Codeman counts its runs as estimates and never reconciles them with the bill ([spend](../budget/spend.md#the-months)). An estimate counts from when the pod's instance started running, which Salad's API tells, so it leaves out the allocation and the image's download that Salad does not bill, often several minutes per pod. Salad's portal shows the usage, by project.
3. **Copy the user's API key** from the portal's **API Access** page. Add it as the secret `CODEMAN_SALAD_API_KEY`. Only the workflow's `open-key`, `close-key` and `release-pod` jobs receive it, the [key jobs](../glossary.md#key-jobs).
4. **Add the variables** `CODEMAN_SALAD_ORGANIZATION` and `CODEMAN_SALAD_PROJECT`, the organization's and the project's names, to the organization's or the repository's variables. A run on `salad-pod` without them fails, naming the one it lacks.
5. **Check the replica quota.** Every container group counts against the organization's quota of replicas, running or not ([quotas](../web/salad/quotas.md)). Each pod is one replica, so the quota caps the pods at once, whatever `concurrency` allows.

## Pods

1. **Choose a GPU class and allow Community hosts.** In `.codeman/settings.yml`:

   ```yaml
   provider: salad-pod
   model: qwen3-coder:30b        # an Ollama model name
   gpu: "RTX 4090 (24 GB)"       # a Salad GPU class's name
   hosts: [community]            # Salad's on-demand GPUs
   priority: high                # the default
   ```

   - `gpu` is a GPU class's name, as [Salad's pricing](https://salad.com/pricing/) and its API list them, in any case ([GPU classes](../web/salad/list-the-gpu-classes.md)).
   - `hosts` must allow `community`. Its default, `[secure]`, allows only Salad Dedicated's classes, which Salad reserves by contract, so without `community` every on-demand class is refused before any group is created ([hosts](../settings/providers.md#hosts)).
   - Only the settings files set `hosts`, the organization's or the repository's: a task's command cannot.
   - Choose a class with enough memory for the model and its cache. Windows, which the hosts run, keeps a part of the GPU's memory, so the pod gets slightly less than the class's name says ([Salad's overview](../web/salad/salad-container-engine-overview-how-saladcloud-works.md)). The pod fits its context to what it finds ([context and the GPU](../settings/pod-engines.md#context-and-the-gpu)).

   Result: the run's tasks get a pod on a node with that GPU class.

2. **Choose a priority.** `high`, the default, is never taken by other workloads. `medium`, `low` and `batch` cost less, but a higher-priority workload may take the pod's node, and its tasks fail as a failed pod's do ([priority](../settings/providers.md#priority), [Salad's priority pricing](../web/salad/priority-pricing.md)).
   - At `medium` and `low`, an instance runs roughly 30 minutes before Salad may take its node ([pricing](../web/salad/saladcloud-pricing.md)). The clock starts when the instance runs, before the pod has pulled and loaded its model.
   - To keep a run within it, give the profile a short [agent time](../settings/reference.md#agent-time), such as `agent-minutes: 20` and `wrap-up-minutes: 5`, a count of 1, and `pod-reuse: run`: a pod that serves several batches, or that is kept for the task's next stage, outlives one run.
   - Nothing guarantees it: a run can still lose its node. List a profile on another provider after this one, as its [fallback](../settings/profiles.md#fallback) for when Salad has no node.

3. **Choose an [engine](../glossary.md#engine)**, as on Runpod: Ollama by default, or vLLM, with its block ([Runpod's pods](runpod.md#pods), [choosing an engine](../settings/pod-engines.md#choosing-an-engine)).
   - Salad cannot pick hosts by CUDA version. A vLLM pod checks its host's driver when it starts, and fails, naming the driver's CUDA, when it is older than 13.0 ([CUDA](../settings/vllm.md#cuda)). A group's pod's generators fail the same way, whatever its engine ([CUDA](../inference/pods.md#creating)).
   - The hosts download the image over home connections, so a pod starts more slowly than on Runpod, more so for vLLM's larger image. Salad does not bill the download, but Codeman counts it ([spend](../budget/spend.md#the-months)). A node too slow for the image moves to another, 3 times at most ([a slow node](../inference/pods.md#a-slow-node)). Whatever happens to Codeman, a pod that does not serve within 25 minutes of its container's start ends itself, so it bills no more than that ([self-termination](../inference/pods.md#self-termination)).

4. **Keep the project for Codeman.** Codeman deletes as orphans the project's container groups of its pool that the [pod registry](../glossary.md#pod-registry) does not hold ([sweeping orphans](../inference/pods.md#sweeping-orphans)). It never touches a group without Codeman's `CODEMAN_*` environment, but a project of its own keeps them apart.

The tasks with the same [pod settings](../glossary.md#pod-settings), in any repository of the organization or its pool, share one pod, up to its parallel requests, as on Runpod ([shared pods](../inference/pods.md#shared-pods)).

## Pod images

> [!IMPORTANT]
> A Salad pod needs a gateway that listens on IPv6 and ends the pod by exiting. Codeman's images from before it supported Salad cannot, so a run on one stops before any group is created: "The pod image … cannot serve on Salad, so no pod was created …". Use a version of Codeman that pins newer images ([pod images](../settings/pod-engines.md#pod-images)).

The official images get that gateway through the [bootstrap](../glossary.md#bootstrap). So does a `pod-image` of your own, on the `open-key` step, unless it is one of those older images ([an image of your own](../settings/pod-engines.md#an-image-of-your-own)).

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| "The pod image … cannot serve on Salad, so no pod was created …" | The version of Codeman pins images from before Salad | Use a version that pins newer images ([pod images](#pod-images)) |
| "Salad's `<class>` runs on community hosts, machines third parties run, which `hosts` does not allow …" | `hosts` lacks `community` | Add `community` to `hosts` in the settings file, if the repository's code may go there |
| "Salad has no GPU class "`<gpu>`" …" | `gpu` names no class of the organization | Copy a class's name from Salad's pricing page, such as `RTX 4090 (24 GB)` |
| "The run's salad account needs `CODEMAN_SALAD_ORGANIZATION` …", or `…_PROJECT` | A variable is missing | Add it to the repository's or the organization's variables |
| "The host's driver supports CUDA …, older than the 13.0 that vLLM's image needs: a fault of this host …" | A vLLM pod landed on a host with an older driver | Try again, which may land on another node, or use `engine: ollama` |
| "… older than the 13.0 that the generators' torch needs: a fault of this host …", in a generator tool's answer | A group's pod landed on a host with an older driver | Try again, which may land on another node |
| "`<model>` does not fit the GPU …" | The model and its cache do not fit wholly on the GPU | Fewer parallel requests, a quantized cache, or a class with more memory ([context and the GPU](../settings/pod-engines.md#context-and-the-gpu)) |
| "Salad gives a container of `<class>` … GB of memory at most, and this pod's generators need … GB …" | A group's generators need more host memory than the class gives a container ([the host's memory](../inference/pods.md#the-hosts-memory)) | Use another class, or move the largest generator, such as video, to a group of its own |
| A generator's job fails with "The host's GPU failed while … loaded or ran (… CUDA error: …), and still fails …" | The GPU or its driver stopped working during the job: a [check in a new process](../inference/pods.md#after-a-jobs-cuda-error) failed too | Try again, which may land on another node |
| A generator's job fails with "The host ran out of memory (its limit: … GiB) …" | The container had less memory than the generator loads | Try again, which may land on another node |
| A generator's job fails with "The host ran out of memory at its limit of … GiB, above the … GB Codeman asked for …" | Codeman's estimate of the generator's host memory falls short ([the host's memory](../inference/pods.md#the-hosts-memory)) | Go on without that generator, or ask for a smaller job; another attempt would likely fail again. Report it, with the pod's log |
| A pod takes long to start | The node downloads the image over a slow connection | Wait: a node too slow for the image moves to another, 3 times at most, and the model must be served within 25 minutes of the group's creation or of its last move ([a slow node](../inference/pods.md#a-slow-node)). The run's log shows each phase, the image's progress and each move ([a Salad pod's phases](../inference/pods.md#a-salad-pods-phases)) |
| "Pod … found no node that downloads its image fast enough: 4 nodes, …" | Four nodes in a row downloaded too slowly | Nothing: the run falls back to the next profile, as when Salad has no room. Try again later, or another GPU class |
| "Pod … was not ready within 25 minutes: …" | The container was created, but the model did not serve in time; or Codeman could not move a slow node | Try again, which may land on another node |
| A task fails mid-run on a pod below `high` | Another workload took the node | Use `priority: high` |
| Every pod stops | The organization's balance reached US$ 0 | Add credits |
