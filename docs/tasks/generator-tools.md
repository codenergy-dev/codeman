# Generator tools

When a [generator profile](../settings/profiles.md#groups) serves a stage, the stage's agent gets a tool for each kind it serves: it writes and refines the prompt, Codeman runs the generator, and the result lands in the agent's work tree as a file. This page says which tools exist, where their files go, and how they reach a generator ([plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md), decision 8).

## The tools

Each tool is offered only when a generator profile of its kind serves the stage. OpenCode names them `media_<tool>`.

| Tool | Kind | Input, besides `path` | Writes |
| --- | --- | --- | --- |
| `generate_image` | `image` | `prompt`; on a pod `width`, `height`, `steps`, `seed`; on OpenRouter `aspect_ratio`, `resolution`, `seed`, as the model takes them | WebP; on OpenRouter WebP, PNG or JPEG, as the model returns |
| `edit_image` | `image` | `source`, an image of the work tree, and `prompt`; the rest as `generate_image` | As `generate_image` |
| `generate_video` | `video` | `prompt`, and `image`, its first frame, optional; on a pod `width`, `height`, `frames`, `fps`, `steps`, `seed`; on OpenRouter `duration`, `resolution`, `aspect_ratio`, `seed`, as the model takes them | H.264 MP4; MP4 on OpenRouter |
| `generate_speech` | `speech` | `text`; on a pod `voice` (described), `max_seconds`, `steps`, `seed`; on OpenRouter `voice`, `instructions`, `speed`, as the model takes them | On a pod Opus or MP3, on OpenRouter MP3 or WAV, as the path's extension says |
| `generate_music` | `music` | `prompt`; on a pod `lyrics`, `seconds`, `bpm`, `steps`, `seed`. Pods only | Opus or MP3, as the path's extension says |
| `generate_3d` | `3d` | `image`, an image of the work tree; on a pod `resolution`, `foreground_ratio`, `seed`. Pods only | GLB |

- **Caps.** On a pod, each parameter has the [generator server's](../inference/generator-server.md#a-job) range, and each call waits at most 20 minutes (30 for music, 60 for video), then cancels its job. On OpenRouter, each parameter takes the values every one of the model's providers takes ([providers](../inference/openrouter.md#their-output)), a video at most 20 seconds and 1080p, an image at most the `2K` tier; a call waits at most 20 minutes (30 for video).
- **Answers.** A call answers the path it wrote and the file's metadata: media type, size, SHA-256, and what the generator reports, such as its size or seed. Never the media, a URL or a credential.
- **At once.** An agent runs at most 4 generations at a time.

## Where files go

Every tool takes `path`, relative to the repository's root.

- **Only where the stage commits.** Codeman refuses a path that [`apply`](../runs/changes.md#change-policy) would drop: outside the stage's `changes`, protected, Codeman's own, a workflow, or a stage whose changes are discarded. It checks before the generator runs, and again with the file's size against the stage's `max-file-bytes`: its [contract's](stage-instructions.md#the-contract), or else the setting's.
- **Its format is read from its bytes.** A file of another format than the path's extension is written with its own extension, and the answer says so.
- **Written as the agent**, in a jail of its own where only the agent's home is writable, without following a link at the path: the tool can write nothing the agent could not.
- **Source images** (`source`, `image`) are read as the agent: regular files of the work tree, PNG, JPEG or WebP, of at most 16 MiB.

## How a tool reaches its generator

The tools are a local MCP server of Codeman's, outside every jail, as [a team's chat](teams.md#the-chat) is. The agent's OpenCode starts the bridge, `/opt/codeman/node /opt/codeman/mcp-bridge.mjs`, which copies its standard input and output to the agent's own Unix socket, bind-mounted in its jail at `/run/codeman-tools/jail/media.sock`. The directory of every agent's socket is hidden in each jail.

| Where the generator runs | What the tool calls |
| --- | --- |
| The agent's [group's pod](../inference/pods.md#a-groups-pod) | The gateway's [generator routes](../inference/self-hosted.md#generator-routes), under the run's token: it submits a job, polls it, downloads its output and deletes it |
| A [pod of its own](../inference/pods.md#a-tools-pod), outside the agent's instance | That pod's generator routes, the same way, under that pod's run's token, which `open-key` opens beside the agent's |
| OpenRouter, in the agent's [group](../settings/profiles.md#groups) | OpenRouter's image jobs, Videos API and speech jobs, with the run's [task key](../glossary.md#task-key): it reads the model's catalog entry when the agent starts, submits once, polls every 10 to 30 seconds, and downloads the result |

> [!IMPORTANT]
> The credential stays in the tools' server, outside the jail. The jail gets only the bridge and a socket.

On a pod, the generators are ready some minutes after the pod's model ([the third stage](../inference/pods.md#the-third-stage)). Until then, a call answers that the pod is still preparing them, and the agent does other work and tries again. When the pod's host has a driver older than the generators need, a call answers so, naming both CUDA versions, and the agent goes on without the tool ([CUDA](../inference/pods.md#creating)). When the host ran out of memory while the model loaded or ran, a call answers so, naming the pod's memory limit, and tells the agent not to ask the same job again on this pod; when the host had the memory Codeman asked for, the answer says so too, since the fault is Codeman's estimate ([the host's memory](../inference/pods.md#the-hosts-memory)).

On OpenRouter ([plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md), decisions 8, 13 and 14):

- **The key goes only to OpenRouter's origin:** HTTPS on `openrouter.ai` or a subdomain, such as a job's regional host. A polling or download URL elsewhere fails the call, without the key; a redirect elsewhere is followed without it.
- **Signed URLs**, which open the media without a key, are downloaded without one, and never reach the agent or the log.
- **No second submission:** a `5xx`, or no answer, at submit fails the call, since the job may have started and may bill.
- **A spent key**, `402` or `403` with `openrouter_key_limit`, ends the call with "the run's budget is spent", as a pod's `402` does.
- **Formats:** WebP, MP3 or the path's choice where every provider of the model writes it, else what it returns among PNG, JPEG, WebP, MP4, MP3 and WAV. A model that returns none of them, such as SVG or raw PCM only, serves no tool.
- **No music or 3D:** OpenRouter has no API for them ([decision 13](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#decisions)).

Every stage goes on without a tool that could not start, or whose pod could not open, with a warning in its log. A tool's pod at its profile's [concurrency](../settings/profiles.md#concurrency) does not open: `select` admits a task by its agent's seats only, a known limitation. A [media stage](media-stages.md#without-its-tools) without any tool of its kinds, and [`assets`](assets-stage.md#without-its-tools) without a kind a profile serves it, also get the warning in the run comment, and their agents are told which kinds they lack and why.
