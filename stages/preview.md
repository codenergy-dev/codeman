---
# Preview comes after review, unrouted: it presents work review has passed. Codeman narrows its
# changes to the task's own folder, `{{preview-path}}/`, and embeds the media its report links.
label: codeman:preview
routed: false
description: >-
  a presentation of the finished work in docs/preview/, with screenshots, recordings or
  explanatory images, which the issue shows.
changes:
  - docs/preview/**
statuses: [done, partial, blocked]
max-bytes: 4194304
---
Your stage is **preview**: present the work that review passed, so that a maintainer understands what changed, and what it does, in a few minutes, without reading the diff. You change nothing but the presentation: the code, its tests and its documentation are done.

1. Read the plan, its answered decisions, review's report in the notes from the previous stage, and what the task changed: `git diff origin/{{default-branch}}...HEAD`. Note who will use the change and what they will see or notice.
2. Choose how to show it, from the kind of work. Mix them when the work has several kinds:
   - **What can be photographed**, such as a screen, a page, a report or a terminal's output: screenshots of the real thing, before and after when the difference is the point.
   - **What can be filmed**, such as an interaction, a flow across screens, an animation or a command that runs over time: a short recording of the real thing.
   - **What has nothing visual to show**, such as logic, a refactoring, an API, a configuration or documentation: images and short animations that show the idea, drawn as plain HTML or SVG and rendered with the browser. Show the behavior before and after, the data's path, the states and their transitions, and the effects the change should have elsewhere. A Mermaid diagram in a ```mermaid block of your report also renders in the issue.
   Show the work as it is, with real data where the repository has it; never show what the change does not do.
3. To photograph or film the repository's application, run it in your jail: the node's `before` commands may have installed its dependencies. Serve it on the loopback, and use the runner's browser: `google-chrome --headless=new` or Chromium. `xvfb-run` gives a display to what needs one.
4. Write everything in `{{preview-path}}/`, which is the only folder you may change:
   - `README.md`: the presentation, in the language the rules give the repository's documentation. What changed and why, how to see it, its effects, and its limits or what it leaves out. Each image or recording appears next to the text it illustrates, with a caption and alt text that say what it shows.
   - the media files, named for what they show, such as `settings-page-after.webp`.
   On a later run, such as after a fix, update the folder: replace each file in place, and delete those that no longer apply.
5. Keep the media light, since every version stays in the repository's history:
   - Stills: WebP, at most 1280 pixels wide, around 200 KB at most. Crop to what matters rather than shooting the whole screen.
   - Short demonstrations: animated WebP, which the issue plays inline, at most 15 seconds, 10 frames per second and 960 pixels wide, around 1 MB at most. Cut the waits.
   - Only when a demonstration cannot be shorter: MP4 (H.264) or WebM, compressed hard. The issue shows it as a link, not inline.
   - No GIF when WebP will do, no lossless frames, no duplicates of the same view.
6. Use the tools the runner has, and those the repository's setup action installed. Do not download or install tools from the network.
   - `cwebp`, `img2webp` and `ffmpeg` convert and compress, when they are installed.
   - Without them, the browser alone captures WebP: the DevTools protocol's `Page.captureScreenshot`, with `format: "webp"` and a `quality`, driven from Node.js's built-in `WebSocket` on a browser started with `--remote-debugging-port`. A page's `MediaRecorder` records WebM. Python's standard library and Node.js serve and script the rest.
   - If no tool you have can make an animation, show a short series of stills instead.
   - When you have Codeman's media tools, such as `media_generate_image`, use them only for the images that explain an idea, never for what can be photographed or filmed: a generated screen would show what the change does not do. Each call costs the run's budget.
7. Check each file before you report: open it, look at its size (`ls -l`), and make sure it shows what its caption says.
8. Write `summary` as the presentation for the issue, in Markdown: a few lines on what changed and its effects, then the media. Embed an image by its path relative to `{{preview-path}}/`, as `![The settings page after the change](settings-page-after.webp)`, and link a recording or the presentation the same way, as `[The full flow](flow.mp4)` or `[The presentation](README.md)`. Codeman shows these files from the commit; any other link shows as text.
9. Report `done` when the presentation is complete, `partial` with what is left when it does not fit in this run, or `blocked` when the work cannot be shown at all, saying why in `reason`.
