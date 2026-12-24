# Media stages

Codeman publishes four media [stages](stages.md): `image`, `video`, `audio` and `model-3d`. Each is a specialist of one kind of media: its agent writes and refines the prompts, calls the [generator tools](generator-tools.md) of its kind, saves the files where the repository uses them, and reports what it made. Without its tools, it makes them by other means. The generalist, [`assets`](assets-stage.md), makes every kind. This page says what each stage makes and may change, how to add one, and what it does without its tools ([plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md), decisions 5, 7 and 9; [plan for media stages in teams](../plans/2026-12-23-media-stages-in-teams-and-an-assets-stage.md), decisions 2, 3 and 7).

## The stages

| Stage | Instructions | Uses tools of kind | May change | Each file, at most | A run, at most |
| --- | --- | --- | --- | --- | --- |
| `image` | [`stages/image.md`](../../stages/image.md) | `image` | `*.webp`, `*.png`, `*.jpg`, `*.jpeg` | 16 MiB | 64 MiB |
| `video` | [`stages/video.md`](../../stages/video.md) | `video` | `*.mp4`, and images for first frames | 64 MiB | 64 MiB |
| `audio` | [`stages/audio.md`](../../stages/audio.md) | `speech` or `music` | `*.opus`, `*.ogg`, `*.mp3`, `*.wav` | 16 MiB | 64 MiB |
| `model-3d` | [`stages/model-3d.md`](../../stages/model-3d.md) | `3d` | `*.glb`, and the images meshes are made from | 64 MiB | 64 MiB |

- **Labels and statuses.** Each one's label is `codeman:<stage>`, such as `codeman:model-3d`. Each reports `done`, `skipped` when nobody asks for its media, `partial` or `blocked`.
- **Routed.** Each is a [routed stage](../glossary.md#routed-stage): the route chooses whether it runs, from its `description`. A repository's file cannot change that ([the contract](stage-instructions.md#the-contract)).
- **Paths.** The patterns match at any depth (`.gitignore` syntax), so the agent saves files where the repository keeps its assets. A node's `changes` narrows them to a folder, such as `changes: public/images/**`.
- **Limits.** The contract's `max-file-bytes` replaces the [`max-file-bytes` setting](../settings/reference.md) for the stage, and its `max-bytes` bounds the run ([the contract](stage-instructions.md#the-contract)). Every version of a file stays in the repository's history: squash-merge the task's pull request.
- **Other stages.** The preview's and design's instructions use the image tools when a generator profile serves them, and run without them otherwise.

## Add one to the pipeline

A media stage runs in a [team](teams.md) or in a node of its own.

- **In a dynamic team,** as in the [template](../../templates/codeman-task.yml), each media stage without a node of its own is already a possible member: the route chooses it when the task needs its media ([dynamic teams](teams.md#dynamic-teams)).
- **In a fixed team,** list it in the team's `stages`, such as `stages: design image code` ([members](teams.md#members)).
- **In a node of its own:**

  1. Add the node to `.github/workflows/codeman-task.yml`, after the route and before review, so review sees the files:

     ```yaml
       image:
         needs: design
         uses: codenergy-dev/codeman/.github/workflows/stage.yml@<codeman-commit-sha>
         permissions: *permissions
         with:
           task: ${{ inputs.task }}
           stage: image
           changes: public/images/**
         secrets: *codeman
     ```

  2. Make the next node need it. `select` passes: a media node after review is refused, as every routed node there is ([what Codeman enforces](pipeline.md#what-codeman-enforces-and-what-it-teaches)).

  The route chooses whether the node works in each leg. In a pipeline without a route, it works on every leg that reaches it; a [`when`](checks-and-hooks.md#when) leaves some tasks out.

Then give it its tools: a generator profile of the stage's kind whose `stages` names the stage, in the [group](../settings/profiles.md#groups) of the profile that serves the stage's agent. On OpenRouter it must be; on a pod, outside that group, it gets a [pod of its own](../inference/pods.md#a-tools-pod). The [profiles' example](../settings/profiles.md#groups) has one. Without it, the stage runs without its tools.

## Without its tools

A media stage's agent always runs. When none of its stage's kinds is available, the agent job logs a warning, its task file says why, and its instructions tell it to make the files by other means.

| Cause | The run comment says, among its problems |
| --- | --- |
| No generator profile of the stage's kinds serves the stage | `` The image stage ran without its generator tools of kind `image`: no generator profile of kind `image` serves it (add one whose `stages` names image). … `` |
| Its profiles are on a [pod of their own](../inference/pods.md#a-tools-pod), which could not open, such as at its profile's [concurrency](../settings/profiles.md#concurrency), which `select` does not check. `open-key` warns too | `` … the pod of its profile `painter` could not open for this run. … `` |
| The tools' server could not start them, or no backend offers the tool, such as an OpenRouter model whose outputs are on no allowed format | `` … the generators' tools could not start them. … `` |

- **The log** says: `` The image stage goes without its generator tools of kind `image`: … Its agent runs all the same: it makes its files by other means, or reports what it could not make. ``
- **The run comment** lists it among a single node's problems, and in a [team](teams.md#media-members), in the member's section.
- **The agent's task file** gains a `## Your generator tools` section, with the kinds it lacks and why.
- **Other means**, by each stage's instructions: SVG, HTML, CSS or a canvas rendered with the runner's headless Chrome, scripts that draw images, synthesize sound or build meshes, and programs on the system or installed in the agent's home, such as ImageMagick, `ffmpeg`, `espeak-ng` or Blender. Its scripts stay in a temporary directory.
- **When they cannot reach the quality a file needs,** such as a photograph or natural narration, the agent reports `partial` or `blocked`, says which files suffered, and names the tools that would help, such as a generator profile of the stage's kind.

## How the issue shows its files

The run comment renders the agent's report safely, but for links to files of the branch that the stage's paths allow, which Codeman builds itself, pinned to the commit, as the [preview's](preview.md#how-the-issue-shows-the-media). A [team](teams.md#media-members)'s section of a media member, and an [`assets`](assets-stage.md) run's report, do the same with their own stage's paths.

| The report writes | The issue shows |
| --- | --- |
| `![The hero image](assets/hero.webp)`, a WebP, PNG, JPEG, GIF or AVIF image | The image, inline |
| `[The hero loop](assets/hero-loop.mp4)` | A link to the file's page, with its kind and size: `(video, 3.1 MB)` |
| `[The search icon](assets/icons/search.svg)` | A link, `(vector image, 2 KB)`: an SVG never shows inline |
| A path the stage may not change, one the branch does not hold, or any other URL | Text, with the URL after it |

- **Kinds named** beside the size: `video` (MP4, M4V, WebM, MOV, MKV, OGV), `audio` (Opus, Ogg, OGA, MP3, WAV, M4A, AAC, FLAC), `3D model` (GLB, glTF, STL, OBJ, FBX, USDZ), `vector image` (SVG) and `font` (WOFF2, WOFF, TTF, OTF). Other files show their size alone.
- Paths are from the repository's root.
