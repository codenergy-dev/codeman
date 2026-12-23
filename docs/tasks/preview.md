# Preview

The preview [stage](stages.md) presents a [task](../glossary.md#task)'s finished work, once review passed it: screenshots, recordings, or images that explain what has nothing visual to show. It writes them in the repository, and the task's issue shows them inline. This page says what it makes, how to add it, what it may commit, and how the issue shows its media.

## What it makes

Its agent chooses the form from the kind of work, and mixes them when the work has several kinds ([`stages/preview.md`](../../stages/preview.md)).

| The work | The presentation |
| --- | --- |
| Can be photographed: a screen, a page, a report, a terminal's output | Screenshots of the real thing, before and after when the difference is the point |
| Can be filmed: an interaction, a flow across screens, a command that runs over time | A short recording of the real thing |
| Has nothing visual: logic, a refactoring, an API, a configuration, documentation | Images and short animations that show the idea: the behavior before and after, the data's path, the states, and the expected effects elsewhere. Mermaid diagrams where they help |

Each run writes:

- `README.md`: the presentation. What changed and why, how to see it, its effects and its limits, with each media file captioned.
- The media files: stills in WebP, short demonstrations in animated WebP, and MP4 or WebM only for what cannot be shorter.
- Its report, which the issue shows with the media embedded ([how the issue shows the media](#how-the-issue-shows-the-media)).

## Add it to the pipeline

The [template](../../templates/codeman-task.yml) has a `preview` node, after review. A pipeline copied before it, or without it, adds the node:

1. Add the `preview` node to `.github/workflows/codeman-task.yml`, as below. Its `needs` is `review`.
2. To photograph or film your application, add `before` commands that install its dependencies, such as `before: npm ci` ([hooks](checks-and-hooks.md#hooks)).
3. To give it ffmpeg or libwebp's tools, name a setup action in its `setup` input ([the tools](#the-tools)).

```yaml
  preview:
    needs: review
    uses: codenergy-dev/codeman/.github/workflows/stage.yml@<codeman-commit-sha>
    permissions: *permissions
    with:
      task: ${{ inputs.task }}
      stage: preview
      setup: .github/actions/codeman-setup
      before: npm ci
    secrets: *codeman
```

`select` refuses a `preview` node that does not come after review: it presents the work review passed ([what Codeman enforces](pipeline.md#what-codeman-enforces-and-what-it-teaches)).

> [!NOTE]
> With a preview node, the pull request is marked ready when the preview ends, not when review passes. A preview that ends `blocked` blocks the task, and the pull request stays a draft until `/codeman continue` lets the preview finish.

## The task's folder

Each task has its own folder: `docs/preview/<the plan's name>/`, such as `docs/preview/2026-12-06-add-rate-limiting/` for the plan `docs/plans/2026-12-06-add-rate-limiting.md`.

- `apply` drops every change outside it, besides the plan's progress notes, so a task never changes another task's presentation ([change policy](../runs/changes.md#change-policy)).
- A later run, such as after a `/codeman fix`, updates the folder: it replaces each file in place, and deletes those that no longer apply.
- The instructions name it with the `{{preview-path}}` placeholder ([placeholders](stage-instructions.md#placeholders)).

## What a run may commit

Every version of a media file stays in the repository's history. Two limits bound it:

| Limit | Value | Past it |
| --- | --- | --- |
| [`max-file-bytes`](../settings/reference.md), each file | 1 MiB by default | The file is dropped |
| `max-bytes` of the preview's contract, all files of one run together, the plan aside | 4 MiB | Nothing is committed, and the task is blocked |

The agent learns of both in its [fix pass](../runs/agent.md#the-fix-pass), before its session ends, so it can shrink the media first. Its instructions also aim far below them:

| Media | Target |
| --- | --- |
| Stills | WebP, at most 1280 pixels wide, around 200 KB |
| Short demonstrations | Animated WebP, at most 15 seconds, 10 frames per second and 960 pixels wide, around 1 MB |
| Longer recordings | MP4 (H.264) or WebM, compressed hard, only when a demonstration cannot be shorter |

> [!NOTE]
> Squash-merge the task's pull request. The default branch then holds only the final files, and the versions of earlier runs stay only in the pull request's refs, which clones do not fetch.

## The tools

The agent uses the tools the runner has, and those the repository's setup action installed. Its instructions forbid downloading or installing tools from the network.

| Tool | On `ubuntu-26.04` | Used for |
| --- | --- | --- |
| Google Chrome, Chromium | Yes | Screenshots in WebP through the DevTools protocol, recordings in WebM through `MediaRecorder`, HTML and SVG drafts rendered as images |
| Xvfb (`xvfb-run`) | Yes | A display, for what needs one |
| Node.js, Python | Yes | Scripts that serve, drive the browser and assemble frames |
| ffmpeg, `cwebp`, `img2webp` | No | Converting and compressing stills, animations and videos |
| Codeman's [image tools](generator-tools.md) | When a generator profile of kind `image` serves `preview` | Images that explain an idea, never what can be photographed or filmed: a generated screen would show what the change does not do. Each call costs the run's budget |

Without ffmpeg or libwebp, the agent still captures WebP stills, and shows a short series of stills where it cannot make an animation. To give it both, add a setup action that installs them from Ubuntu's signed archive, and name it in the node's `setup` ([the repository's setup action](../runs/agent.md#the-repositorys-setup-action)).

`.github/actions/codeman-setup/action.yml`:

```yaml
name: Codeman setup
description: Tools Codeman's agents need that the runner image lacks.
runs:
  using: composite
  steps:
    - name: Install ffmpeg and libwebp's tools
      shell: bash
      run: |
        sudo apt-get update
        sudo apt-get install --yes --no-install-recommends ffmpeg webp
```

## How the issue shows the media

The preview's report goes in its run comment on the issue. Like every report, it is [rendered safely](comments.md#safe-rendering): links and images show as text. The preview's links to files of its task's folder are the exception.

| The report writes | The issue shows |
| --- | --- |
| `![The settings page](settings.webp)`, an image of the folder | The image, inline. Animated WebP and GIF play |
| `[The full flow](flow.mp4)`, any other file of the folder | A link to the file's page, with its size, and its kind for a video, an audio file, a 3D model, an SVG or a font ([kinds named](media-stages.md#how-the-issue-shows-its-files)): `(video, 3.1 MB)` |
| `[The presentation](README.md)` | A link to the presentation, which the platform renders |
| A path the folder does not hold, a path out of it (`../`), or any other URL | Text, with the URL after it |

- Codeman builds each link itself, pinned to the commit at the head of the [task branch](../glossary.md#task-branch) when the run ends: `https://github.com/<owner>/<repository>/blob/<commit>/<path>?raw=true` for an image. The links stay valid after the branch is deleted.
- In a private repository, the images show to those who can read it, signed in to GitHub.
- GitHub plays only the videos uploaded to it as attachments, which have no public API. A video of the repository is a link.

## Change its instructions

The preview is a stage Codeman publishes, like [`resolve-conflicts`](checks-and-hooks.md#resolve-conflicts). A repository's `.codeman/stages/preview.md`, or the node's `instructions`, changes its text and may narrow its contract ([stage instructions](stage-instructions.md)):

- `extends: codeman/preview` adds a text to Codeman's, such as the screens to show first.
- `changes` narrows its paths, within its task's folder.
- `max-bytes` lowers its limit, never raises it.
- `statuses` cannot add `skipped`: every task it reaches gets a presentation. To leave some tasks out, give the node a [`when`](checks-and-hooks.md#when).

## How it works

```mermaid
flowchart TD
  review["review: done"] --> post["Review's report on the pull request,<br/>which stays a draft"]
  post --> preview["preview: writes docs/preview/&lt;plan&gt;/"]
  preview --> apply{"apply: in the folder,<br/>within max-bytes?"}
  apply -->|no| fix["Fix pass, then dropped files<br/>or nothing committed"]
  apply -->|yes| commit["Committed to the task branch"]
  commit --> comment["Run comment: the report, with<br/>the folder's media pinned to the commit"]
  comment --> done(["codeman:done<br/>pull request ready"])
```

1. Review passes, and posts its report on the pull request, which stays a draft.
2. The preview node works, with the label `codeman:preview`.
3. `apply` keeps only the changes in the task's folder, checks the run's total against `max-bytes`, and commits them.
4. It reads the folder's files at the head of the task branch, and renders the report with the links to them as the table above says.
5. The preview is the last node: the task becomes `codeman:done`, and the pull request is marked ready for review.
