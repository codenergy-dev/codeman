# Media stages

Codeman publishes four media [stages](stages.md): `image`, `video`, `audio` and `model-3d`. Each one's agent writes and refines the prompts, calls the [generator tools](generator-tools.md) of its kind, saves the files where the repository uses them, and reports what it made. This page says what each stage makes and may change, how to add one, and when its run ends before its agent starts ([plan for generators](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md), decisions 5, 7 and 9).

## The stages

| Stage | Instructions | Needs a tool of kind | May change | Each file, at most | A run, at most |
| --- | --- | --- | --- | --- | --- |
| `image` | [`stages/image.md`](../../stages/image.md) | `image` | `*.webp`, `*.png`, `*.jpg`, `*.jpeg` | 16 MiB | 64 MiB |
| `video` | [`stages/video.md`](../../stages/video.md) | `video` | `*.mp4`, and images for first frames | 64 MiB | 64 MiB |
| `audio` | [`stages/audio.md`](../../stages/audio.md) | `speech` or `music` | `*.opus`, `*.ogg`, `*.mp3`, `*.wav` | 16 MiB | 64 MiB |
| `model-3d` | [`stages/model-3d.md`](../../stages/model-3d.md) | `3d` | `*.glb`, and the images meshes are made from | 64 MiB | 64 MiB |

- **Labels and statuses.** Each one's label is `codeman:<stage>`, such as `codeman:model-3d`. None is routed. Each reports `done`, `skipped` when the plan asks for none of its media, `partial` or `blocked`.
- **Paths.** The patterns match at any depth (`.gitignore` syntax), so the agent saves files where the repository keeps its assets. A node's `changes` narrows them to a folder, such as `changes: public/images/**`.
- **Limits.** The contract's `max-file-bytes` replaces the [`max-file-bytes` setting](../settings/reference.md) for the stage, and its `max-bytes` bounds the run ([the contract](stage-instructions.md#the-contract)). Every version of a file stays in the repository's history: squash-merge the task's pull request.
- **Other stages.** The preview's and design's instructions use the image tools when a generator profile serves them, and run without them otherwise.

## Add one to the pipeline

1. Add a generator profile of the stage's kind whose `stages` names the stage, in the [group](../settings/profiles.md#groups) of the profile that serves the stage's agent. On OpenRouter it must be; on a pod, outside that group, it gets a [pod of its own](../inference/pods.md#a-tools-pod). The [profiles' example](../settings/profiles.md#groups) has one.
2. Add the node to `.github/workflows/codeman-task.yml`, before review, so review sees the files:

   ```yaml
     image:
       needs: code
       uses: codenergy-dev/codeman/.github/workflows/stage.yml@<codeman-commit-sha>
       permissions: *permissions
       with:
         task: ${{ inputs.task }}
         stage: image
         changes: public/images/**
       secrets: *codeman
   ```

3. Make review need it.

A media node is not routed: it runs on every task that reaches it. Give it a [`when`](checks-and-hooks.md#when) to leave some tasks out. A media stage cannot be a [team](teams.md)'s member.

## When its agent does not run

A media stage's agent has no other way to make its files. Its run ends before the agent starts, with an error that says why, when:

| Cause | Error |
| --- | --- |
| No generator profile of the stage's kinds serves the stage | `` The image stage makes its files with a generator's tool, and no generator profile of kind `image` serves it: … `` |
| Its profile is on a [pod of its own](../inference/pods.md#a-tools-pod), which could not open, such as at its profile's [concurrency](../settings/profiles.md#concurrency), which `select` does not check: `open-key` fails, after ending the runs it opened | `` The stage makes its files with a tool of kind `image`, whose pod could not open: see the warnings above. The agent does not run. `` |
| The agent job got no run on that pod, such as from an older workflow file | `` … runs on a pod of its own, which open-key did not open for this run: see its log. The agent did not run. `` |
| The tools' server could not start, or no backend offers the tool, such as an OpenRouter model whose outputs are on no allowed format | `` … no tool of kind `image` could start: see the warnings above. The agent did not run. `` |

`open-key` checks the second; the agent job checks the first and third before the harness is installed, the last once the tools' server starts. The issue then says that the run failed or that the agent produced no result; the failed job's log has the error. Any other stage goes on without the tool, with a warning in its log.

## How the issue shows its files

The run comment renders the agent's report safely, but for links to files of the branch that the stage's paths allow, which Codeman builds itself, pinned to the commit, as the [preview's](preview.md#how-the-issue-shows-the-media):

| The report writes | The issue shows |
| --- | --- |
| `![The hero image](assets/hero.webp)` | The image, inline |
| `[The hero loop](assets/hero-loop.mp4)` | A link to the file's page, with its kind and size: `(video, 3.1 MB)` |
| A path the stage may not change, one the branch does not hold, or any other URL | Text, with the URL after it |

Paths are from the repository's root.
