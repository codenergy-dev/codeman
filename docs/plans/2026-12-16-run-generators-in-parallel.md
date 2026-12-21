---
status: pending
created_at: 2026-12-16T11:48:34-03:00
updated_at: 2026-12-16T11:48:34-03:00
commit: e2818f5
---

# Run several generators at once when the pod has room

## Goal

A group's pod runs several generators' jobs at once, beside its language model, whenever the GPU's and the host's memory hold them all, and makes them wait otherwise. No job starts that the pod's memory cannot hold, as far as Codeman has measured it.

## Context

The maintainer asked for it on 2026-12-16: use the most of the hardware for the demand at hand, and never let a job in that would exhaust a memory and waste paid GPU time.

What the [plan for generators](2026-12-08-generate-images-video-audio-and-3d-on-pods.md) leaves in place:

| Mode | When | Jobs at once |
| --- | --- | --- |
| Swap | The model and the largest generator do not fit the GPU together | The model, or one generator |
| Side by side | They fit | The model and one generator (its step 48) |

- **One decision point:** step 48 leaves one place in the pod's supervisor that says whether a job may start now. This plan changes its answer, not its callers.
- **What a job needs on the GPU** is known at the generator server's defaults, from PyTorch's own peak (its decision 35). A larger job, which the tasks' caps allow, has no measure.
- **PyTorch takes more than it needs:** it keeps freed memory for reuse, up to all the GPU has, and gives it back only to its own process. A prediction holds for the neighbours only with a cap on each process.
- **The host's memory** has no such cap inside a container. When it runs out, the kernel kills a process, which may be the model's.
- **One server per family, one model at a time:** image, video, speech and music share the diffusers family's process. Today only a 3D job could run beside another.
- **vLLM takes all the memory it is given,** for its K/V cache. Without a limit on its share, no second job ever finds room.

**What it can bring is bounded.** Two jobs share the GPU's cores, so each runs slower: the gain is a short job that no longer waits for a video of 6 minutes, and loads that overlap with runs, more than a shorter total. Step 1 measures it before the rest is built.

## Decisions

1. **Which jobs may run together.**
   - **Options:**
     - (a) **Different families only:** 3D beside one of the others. It needs no new process.
     - (b) **Different models:** one server per model at work, so that an image runs beside a video. Each takes its own CUDA context on the GPU, and its Python and torch on the host.
   - **Recommendation:** (b): an image or a voice waiting for a video is the common case. Two jobs of one model still take turns.
   - **Answer:** open.
2. **A job larger than the measured one.**
   - **Options:**
     - (a) **It runs with no other generator,** within the memory the pod keeps free, and fails with its own out-of-memory error if that is not enough.
     - (b) **As (a), and the model unloads for it,** as on a pod that swaps, so the job has the whole GPU. The other tasks' requests wait meanwhile.
     - (c) **An estimate from its size,** from several measures per model: more dispatches, and an estimate that may be wrong.
   - **Recommendation:** (b): it is the only one that runs every job the GPU can hold.
   - **Answer:** open.
3. **The GPU's memory for more than one job.**
   - **Options:**
     - (a) **What the model cannot use:** vLLM's K/V cache gets what its parallel requests take at their full context, and the rest is the generators'. The cache then keeps fewer old prefixes.
     - (b) **The model first:** the generators get their largest peak only, as in step 48, and a second job runs only if it fits inside it, such as 3D beside an image.
     - (c) **A setting** that gives the generators' share.
   - **Recommendation:** (a), with the gateway's log naming both shares.
   - **Answer:** open.
4. **The host's memory.**
   - **Options:**
     - (a) **Use what the host gave:** Codeman asks what one job at a time needs, as today, and a second job starts only if the pod's room then holds its measured peak, with a margin of 20% or 4 GiB, whichever is larger. Hosts often give more than asked: 46.6 GiB and 83.8 GiB of room for asks of 37 and 38 GB.
     - (b) **Ask for enough for two jobs:** fewer hosts qualify, and some cost more.
   - **Recommendation:** (a).
   - **Answer:** open.

## Steps

1. **The gain, measured.** The live `generate` check gets an input that sends two jobs at once, and times them against the same two in turn: an image beside a video, and 3D beside a video. Dispatched by the maintainer on an RTX PRO 6000, after the plan for generators is complete. Done when the times, and both memories' peaks, are recorded here. If a short job does not end much sooner, or the total grows, the plan stops here.
2. **The ledger of memory.** The supervisor keeps, for the GPU and for the host, what the pod has, what the model holds, and what each running job reserved. A job reserves its model's measured peak and margin in both before it starts, and gives them back once its process released them. Done when unit tests cover a job that fits, one that waits, one whose measure is missing, and reservations returned after a failure, a crash and a cancellation.
3. **A cap on each process** on the GPU: `torch.cuda.set_per_process_memory_fraction` at its reservation, so that a wrong prediction fails its own job only. Done when the generator server's tests cover it, and a job over its cap fails with an out-of-memory error that names the cap.
4. **The host checked before each load:** the pod's room is read again right before a job starts, and one model loads at a time, the moment that takes the most. Short of room, the job waits; it never fails for it. Done when unit tests cover both.
5. **One server per model at work** (decision 1), stopped when idle and its memory is needed. Done when unit tests cover two models of one family at once, and an idle server stopped to let a job in.
6. **Fair queues:** a job that does not fit yet is passed by smaller ones for a bounded time only, so that a video is not starved by images. Done when unit tests cover it.
7. **The model's share** (decision 3) and **the larger jobs** (decision 2). Done when unit tests cover both.
8. **Docs, and a last dispatch:** [pods](../inference/pods.md) and [the e2e suite](../development/e2e/suite.md); then step 1's two pairs on the finished code, one kind beside the other, with no process killed and no memory exhausted. Done when recorded here.

## Out of scope

- Several GPUs per pod.
- Two jobs of the same model at once.
- Moving a running job to free memory for another.
- Generators at once on a pod whose services swap.
