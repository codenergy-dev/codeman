# The generator server

A [group's pod](pods.md#a-groups-pod) serves its generators with Codeman's generator server, a Python program in [`generators/server/`](../../generators/server/main.py) ([plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md), decisions 2, 8, 9 and 17). The pod's [gateway](../glossary.md#gateway) starts it and is its only client; this page is the interface between them.

## Families

One process per family, each with its family's Python environment from Codeman's [locks](../development/dependencies.md#re-lock-the-generators):

| Family | Kinds | Models | Pipeline |
| --- | --- | --- | --- |
| `diffusers` | `image`, `video`, `music`, `speech` | FLUX.2 klein 4B, Wan2.2 TI2V-5B, ACE-Step 1.5 XL turbo, VoxCPM2 | diffusers' `Flux2KleinPipeline`, `WanPipeline` and `WanImageToVideoPipeline`, `AceStepPipeline`; voxcpm's `VoxCPM` |
| `triposr` | `3d` | TripoSR, with BiRefNet as its helper | TripoSR's own code, with [Codeman's patches](../development/dependencies.md#triposrs-patches) |

**The diffusers pipelines' dtypes:** bfloat16 with CPU offload on a GPU, float32 on a CPU. Wan2.2's VAE stays in float32, as its card asks, and the modules diffusers keeps in float32 stay so. `WanImageToVideoPipeline` is built on `WanPipeline`'s own components, with `expand_timesteps` and no image encoder, and not with `from_pipe`: diffusers 0.43.0's `from_pipe` casts the shared components to its `dtype`, float32 when none is given, which doubled Wan2.2's transformer and text encoder in the host's memory and on the GPU (step 41 of the [plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md)).

## Starting and stopping

The gateway installs each family's environment in the pod's [third stage](pods.md#the-third-stage), once a run asks for one of its kinds, then starts a family's server when it first needs it ([the supervisor](pods.md#the-supervisor)), with a command such as:

```sh
<venv>/bin/python -X faulthandler -I generators/server/main.py --family diffusers \
  --models /weights --serve image:black-forest-labs/FLUX.2-klein-4B \
  --serve speech:openbmb/VoxCPM2 --listen unix:/run/codeman/diffusers.sock
```

| Option | Meaning |
| --- | --- |
| `--family` | `diffusers` or `triposr` |
| `--models` | The weights' directory: each model in `<models>/<model ID>/`, as the gateway downloaded and checked them. A model served whose directory is not there yet fails its load, not the server's start: the gateway downloads each model once a run asks for it, and sends its jobs after |
| `--serve KIND:MODEL` | A model to serve, repeated; its kind must be one of its family's |
| `--listen` | `unix:<absolute path>`, `127.0.0.1:<port>` or `[::1]:<port>`; anything else is refused |
| `--code` | The families' code, `<code>/<family>/`: TripoSR's package for `triposr` |
| `--manifest` | Codeman's `generators/manifest.json`: the server checks the SHA-256 of every source file it imports from the downloads (TripoSR's package, BiRefNet's `birefnet.py`) before it starts |
| `--outputs` | Where the server creates its own output directory; the system's temporary directory by default |
| `--device` | `auto` (the default: CUDA when torch sees a GPU), `cpu` or `cuda` |
| `--gpu-cap-bytes` | The most PyTorch may reserve on the GPU ([the GPU's memory](#the-gpus-memory)); no cap by default |
| `--threads` | torch's CPU threads |
| `--preload` | Load the first model served at start, in the background, instead of at its first job |
| `--fake music` | The e2e suite's fake music generator, a chord through the real encoder ([decision 11](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#decisions)) |

- **A crash's stack:** `-X faulthandler` makes a fatal signal, such as `SIGSEGV`, print Python's stack of each thread to standard error, which `-I` would not turn on from `PYTHONFAULTHANDLER`. The pod's log keeps the whole dump, and the job's error quotes its first line and the crashed thread's last calls ([the supervisor](pods.md#the-supervisor)).
- **Checked on the GPU first:** on a `cu130` pod, before any server starts, the gateway runs each family's Python, started the same way, on a tiny CUDA operation ([the generators' GPU check](pods.md#the-generators-gpu-check)).
- **Ready** when `GET /health` answers: the socket listens before any model loads. Models load at their first job, or with `--preload`; `/health` gives each one's state.
- **One model at a time:** a model's load first unloads the one the process holds, so that its memory never counts two ([the host's memory](pods.md#the-hosts-memory), [the GPU's](pods.md#what-the-generators-need)). The same model asked again stays loaded, as after its job: in the host's memory for diffusers' pipelines, on the GPU for the others.
- **A job that fails or is cancelled** unloads its model too: a pipeline interrupted under CPU offload may leave a part of it on the GPU. An input image refused before the model runs does not. An unload that fails is logged, and the job ends as it did.
- **Stop** with `SIGTERM`: running jobs are cancelled, the socket and the outputs are removed, and the process exits 0. Stopping the process is also the surest way to free a GPU.
- **Offline:** the server sets `HF_HUB_OFFLINE`, `TRANSFORMERS_OFFLINE` and `HF_DATASETS_OFFLINE` before any library loads, and `USE_HUB_KERNELS=NO`, so transformers loads no compiled kernels from the Hub ([Hub kernels](../development/dependencies.md#hub-kernels)), and loads models from `--models` only, with safetensors, or `weights_only=True` for TripoSR's and VoxCPM2's pickles. It makes no network request.

## Routes

The body of every request and answer is JSON, except a job's output.

| Route | Answer |
| --- | --- |
| `GET /health` | `200`: `family`, `device`, `models` (each with `kind` and `state`: `unloaded`, `loading`, `loaded` or `failed`) and `jobs` (`queued`, `running`) |
| `POST /jobs` | `202` and the job, with `Location: /jobs/<id>`; `400` for a bad parameter, `404` for a model not served, `413` above 24 MiB, `415` without JSON, `429` when 8 jobs wait |
| `POST /validate` | `200` and the job's `model`, `task` and `params`, its defaults filled in, without queueing it; otherwise as `POST /jobs`. The gateway checks each job this way before it queues it, so a bad parameter never waits for a swap |
| `GET /jobs/<id>` | `200` and the job; `404` when unknown, deleted or expired |
| `GET /jobs/<id>/output` | `200` and the file, with its media type; `409` before the job succeeds |
| `DELETE /jobs/<id>` | `200`: cancels the job if it has not finished, and deletes it and its output |
| `POST /unload` | `200` and the models unloaded; `409` while a job runs |

A job ID is 32 hexadecimal characters; no route takes a path. A job's output is a file in the server's own directory, named after the job's ID, and is kept for an hour after the job finishes unless deleted first.

### A job

`POST /jobs` takes `model`, `task` and the task's parameters, all optional but those marked required. Unknown parameters are refused. Each task's caps hold on the server, whatever the tool sends; `timeout`, in seconds, defaults to its cap.

| Task | Kind | Parameters | Output |
| --- | --- | --- | --- |
| `image` | image | `prompt` (required, 4,000 characters), `width` and `height` (64 to 2,048, multiples of 16; 1,024), `steps` (1 to 50; 4), `seed`, `timeout` (600) | WebP |
| `edit` | image | As `image`, and `image` (required): the source image in base64, PNG, JPEG or WebP, at most 16 MiB and 4,096 × 4,096 pixels; its size, within 1,024, by default | WebP |
| `video` | video | `prompt` (required), `image` (the first frame, optional), `width` and `height` (64 to 1,280, multiples of 32; 1,280 × 704, or 704 × 1,280 for a portrait image), `frames` (5 to 121, 4k + 1; 121), `fps` (8 to 30; 24), `steps` (1 to 50; 50), `seed`, `timeout` (3,600) | H.264 MP4 |
| `speech` | speech | `text` (required, 2,000 characters), `voice` (a description, 300 characters, which VoxCPM2 reads in parentheses before the text), `max_seconds` (1 to 120; 30), `steps` (1 to 30; 10), `format` (`opus` or `mp3`), `seed`, `timeout` (900) | Opus in Ogg, or MP3, 48 kHz mono |
| `music` | music | `prompt` (required, 1,000 characters), `lyrics` (4,000 characters), `seconds` (10 to 240; 30), `steps` (1 to 60; 8), `bpm` (30 to 300), `format`, `seed`, `timeout` (1,800) | Opus in Ogg, or MP3, 48 kHz stereo |
| `3d` | 3d | `image` (required), `resolution` of the marching cubes (32 to 512; 256), `foreground_ratio` (0.5 to 1; 0.85), `seed`, `timeout` (900) | GLB with vertex colours |

A `3d` image with a transparent pixel keeps its alpha channel; one without goes through BiRefNet to remove its background.

### Its states

```mermaid
stateDiagram-v2
  [*] --> queued: POST /jobs
  queued --> running: the previous job ends
  running --> succeeded
  running --> failed: an error, or past its timeout
  queued --> cancelled: DELETE
  running --> cancelled: DELETE
```

The job, as `GET /jobs/<id>` answers it:

```json
{
  "id": "3f2a…", "model": "black-forest-labs/FLUX.2-klein-4B", "task": "image",
  "state": "succeeded", "created_at": "…Z", "started_at": "…Z", "finished_at": "…Z",
  "progress": { "step": 4, "steps": 4 }, "load_seconds": 41.2, "error": null,
  "gpu_allocated_peak_bytes": 13207024435, "gpu_reserved_peak_bytes": 13958643712,
  "output": { "media_type": "image/webp", "bytes": 81234, "sha256": "…", "width": 1024, "height": 1024, "seed": 7 }
}
```

- Jobs run one at a time, in order. A job's first run of its model includes the model's load, which `load_seconds` gives, without the unload of the model before it; it is `null` for a job whose model was already loaded.
- `gpu_allocated_peak_bytes` and `gpu_reserved_peak_bytes` give [the GPU's memory](#the-gpus-memory) at its peak, once the job ended, failed or not.
- `progress` follows the pipeline's steps; a cancelled or late job stops at the next step.
- `error` gives the exception's type and message, at most 500 characters; the traceback goes to the server's standard error.
- `output` adds `width`, `height`, `frames`, `fps`, `seconds`, `sample_rate`, `channels`, `vertices` or `faces`, as the kind has them, and the `seed` used.

### The GPU's memory

PyTorch keeps the memory it frees, to use it again. So `nvidia-smi`'s figure grows with the GPU, above what the job needs (decision 35 of the [plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md)). The server gives PyTorch's own figures ([`gpu.py`](../../generators/server/codeman_generators/gpu.py)):

| Figure | From | What it counts |
| --- | --- | --- |
| `gpu_allocated_peak_bytes` | `torch.cuda.max_memory_allocated()` | The tensors: what the job needs |
| `gpu_reserved_peak_bytes` | `torch.cuda.max_memory_reserved()` | The tensors, and what PyTorch keeps for reuse |

- **Per job:** the peaks restart before each job, so they include its model's load, but not the model unloaded for it.
- **`null`** before the job ends, on a CPU, and when they cannot be read: a failed read is logged, and never fails the job.
- **After each job,** the server gives the memory kept for reuse back to the GPU (`torch.cuda.empty_cache()`), since its process stays up beside the [other services](pods.md#side-by-side). After a job that succeeds, VoxCPM2, TripoSR and BiRefNet stay loaded on the GPU, and diffusers' pipelines move back to the host's memory.
- **Expandable segments,** on a GPU whose [GPU check](pods.md#the-generators-gpu-check) found that they work: the gateway starts the server with `PYTORCH_ALLOC_CONF=expandable_segments:True` ([PyTorch's allocator](../web/pytorch/c10-cuda-cudacachingallocator-cpp-at-v2-14-1.md#expandable-segments)). The video at the server's defaults failed under its cap of 25.34 GiB without them, with 7.66 GiB reserved and free in pieces too small for its next block (decision 40 of the [plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md)).
- **A cap,** with `--gpu-cap-bytes`, which the gateway gives on a pod whose services run [side by side](pods.md#side-by-side): the server sets it once, before its first model loads ([`torch.cuda.set_per_process_memory_fraction`](../web/pytorch/torch-cuda-memory-py-at-v2-14-1.md)). At the cap, PyTorch first gives back what it keeps for reuse ([its allocator](../web/pytorch/c10-cuda-cudacachingallocator-cpp-at-v2-14-1.md)), so a job that needs less runs as without one. A job that needs more fails with "OutOfMemoryError: the job needs more GPU memory than the N GiB its pod keeps for it beside the language model: ask for a smaller one, such as fewer pixels or frames."

## Encoding

Decision 9's formats:

- **WebP** from Pillow, and **GLB** from trimesh, in the server's process.
- **H.264 MP4, Opus and MP3** from imageio-ffmpeg's FFmpeg, run as a separate process fed raw frames or samples through a pipe, with no environment but `PATH` (decision 17). The GPL binary is never loaded into the server.

## Security

> [!IMPORTANT]
> The server has no authentication of its own. The gateway authorizes every job with the run token, then calls the server; nothing else may reach it.

- It listens only on a Unix socket, created readable by its user only, or on the loopback address. A pod's port maps to the gateway alone.
- No request names a file: inputs come in the body, outputs are named after the job's random ID, and the server checks that an adapter wrote only that file.
- Requests are capped before they are read (24 MiB), and input images before they are decoded.
- Code it imports from the downloads is checked against the manifest's SHA-256 when it starts with `--manifest`, and imported as a module of its own: BiRefNet's `birefnet.py` never through `trust_remote_code`.
- Its own code travels inside the gateway's bundle, which the [bootstrap](pods.md#starting) checks by SHA-256: a pod runs the server of the gateway's commit, with no other download.

## Tests

The unit tests use the standard library and fake pipelines, and run in `npm test`; the spot tests run the real models on CPU in Docker ([the generator server's tests](../development/generator-server.md)).
