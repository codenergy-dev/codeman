---
status: pending
created_at: 2026-12-17T14:35:55-03:00
updated_at: 2026-12-17T14:35:55-03:00
commit: 2dcf043
---

# Ask for the host's memory on every pod

## Goal

Every pod asks its provider for the host memory its engine needs, whether or not it serves generators, so that no paid pod fails because its host has too little.

## Context

Codeman asks for host memory only for a group's pod, one with generators. A pod of a language model alone asks for none:

| Provider | What such a pod gets today |
| --- | --- |
| Runpod | Any host of its GPU type: the creation sends no `minRamPerGpu` ([create a pod](../web/runpod/create-a-pod.md#the-hosts-memory)) |
| Salad | A container of 32 GB, Codeman's default |

Step 49 of the [plan for generators](2026-12-08-generate-images-video-audio-and-3d-on-pods.md) counts what each engine holds: vLLM's processes, 4.5 GiB as measured once with a small model, and up to 4 GiB of images; Ollama's `llama-server`, up to 8 GiB of earlier prompts. Its decision 39 left these pods to a plan of their own, since they are the ones used most, and a need no host meets now creates no pod.

No pod without generators is known to have failed for this. The risk is of hosts with little memory, of which Community Cloud may have more.

## Decisions

1. **What a pod without generators asks.**
   - **Options:**
     - (a) **The engine's part and the margin of 2 GiB,** from step 49's function: about 7 GB with vLLM, 11 with images, 12 with Ollama.
     - (b) **As (a), and the model's weights,** in case the engine holds them in the host's memory while it loads. Safer, but a model of 60 GB would ask for a host with more than 60, perhaps for nothing.
   - **Recommendation:** (a), after step 1 measures the load. (b) only if the load does hold the weights.
   - **Answer:** open.
2. **When no host with that memory has room.**
   - **Options:**
     - (a) **No pod,** as for a group's pod: the profile is unavailable, and the next one is tried.
     - (b) **A pod without the ask,** with a warning in the log: the run goes on as it would today.
   - **Recommendation:** (a): the point is not to pay for a pod that may fail. At 7 to 12 GB, few hosts are left out.
   - **Answer:** open.
3. **`llama-server`'s checkpoints,** which nothing limits as a whole (decision 39 of the plan for generators).
   - **Options:**
     - (a) **Measure first,** with a model that makes them, such as a Gemma 3, at a long context.
     - (b) **Limit them now** (`LLAMA_ARG_CTX_CHECKPOINTS`): less memory, and more of a long prompt processed again.
   - **Recommendation:** (a), in step 1's dispatch.
   - **Answer:** open.

## Steps

1. **The host's memory, measured** on a pod without generators: the live check prints the pod's host memory at its peak while the engine loads, once it serves, and after long prompts, for vLLM and for Ollama. Dispatched by the maintainer. Done when recorded here.
2. **The ask** (decisions 1 and 2), from the one function that gives a group's pod its need, on Runpod and on Salad, where it never goes below today's 32 GB. Done when unit tests cover both engines on both providers, and a pod that finds no host.
3. **The checkpoints** (decision 3). Done when the figure is in the function, or the limit in Ollama's environment, with tests.
4. **The docs:** [pods](../inference/pods.md) and the settings' pages. Done when they say what every pod asks for.

## Out of scope

- A setting to choose the host's memory.
- The generators' part, which the plan for generators covers.
