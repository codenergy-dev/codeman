---
status: completed
created_at: 2026-12-06T21:54:00-03:00
updated_at: 2026-12-07T12:07:00-03:00
commit: a9cd8fb
---

# Add a preview stage

## Goal

Codeman publishes a `preview` stage that runs after review passes. It presents the finished work in `docs/preview/`: screenshots of what can be photographed, recordings of what can be filmed, and explanatory images or animations of what has nothing visual to show. The task's issue shows that media inline.

## Context

- A stage of the repository's own may already come after review, unrouted. When review passes, its report goes on the pull request, which stays a draft. The nodes after review then work, and the last one to finish marks the pull request ready and the task done ([stage instructions](../tasks/stage-instructions.md#new-stages)). The e2e scenario `pipeline/custom-preview-after-review` uses a `preview` stage of the repository's own as its example.
- Codeman already publishes stages that no default pipeline places: `resolve-conflicts` and `merge` (`PACKAGED_STAGES` in `src/stages.ts`). A repository's file of such a stage keeps its contract and may only narrow it. `preview` fits there: it would be commented out after review in `templates/codeman-task.yml`, as `merge-check` and `resolve-conflicts` are.
- The agent's text is [safely rendered](../tasks/comments.md#safe-rendering): links and images show as text, so the agent cannot put an image in a comment itself. Codeman must build the image URLs, pinned to the commit that holds the files.
- GitHub's Markdown shows repository images inline, animated WebP and GIF included. It does not play a video file from a repository: only videos uploaded as attachments, which have no public API. So a video in the repository shows as a link.
- The `ubuntu-26.04` runner has Google Chrome, Chromium, Xvfb, Firefox, Python and Node.js. It has no ffmpeg, libwebp tools or image optimizers (`docs/web/github/runner-images-ubuntu2604-readme-md-at-e015a08.md`). A node's `setup` action can install tools before the jail; the agent has no `sudo`.
- `max-file-bytes` (1 MiB by default) already caps each changed file. Nothing caps a run's total.
- Every run of a stage adds blobs to the task branch's history. A squash merge keeps only the final files on the default branch; the earlier ones stay only in the pull request's refs, which clones do not fetch.
- A preview that ends `blocked` blocks the task and leaves the pull request a draft, as any node after review does today. This plan keeps that behavior.

## Decisions

The maintainer accepted every recommendation on 2026-12-06: 1A, 2A, 3B, 4B, 5A and 6A.

1. **How the issue shows the media.**
   - A. The agent's report may embed an image by a relative path, `![caption](screen.webp)`. Codeman resolves it in the task's preview folder and, when the stage committed that file, rewrites it to `https://github.com/<owner>/<repository>/blob/<commit>/<path>?raw=true`. A video becomes a link, with its size. Every other link and image stays escaped, as today.
   - B. Codeman appends a gallery of every image the stage committed, captioned by file name, after the agent's report.
   - C. The run comment only links the presentation's `README.md` at the commit.
   - **Recommendation: A.** The media sits next to the text that explains it, and Codeman alone builds every URL, from its own commit and paths it accepted. Pinning to the commit keeps the images visible after the task branch is deleted.
2. **Where the presentation appears.**
   - A. The preview's run comment on the issue.
   - B. The issue, and the same report posted on the pull request, as review's report is.
   - **Recommendation: A**, as the request asks. B is a small addition if reviewers of the pull request should see it too.
3. **How the repository's size is bounded.**
   - A. Targets in the stage's instructions only, with `max-file-bytes` as the hard limit per file.
   - B. A as well, plus a new contract field, `max-bytes`: the most bytes one run of a stage may add, all files together. Preview's contract sets it to 4 MiB; any stage of the repository's own may use it. A run over it gets the [fix pass](../runs/agent.md#the-fix-pass), which tells the agent to shrink the media. If it is still over, Codeman commits nothing and the task becomes blocked, as with `max-files`.
   - **Recommendation: B.** Instructions alone do not stop a model that writes a 20 MiB recording in 1 MiB parts. It changes the contract's format, a public interface, which is why it is asked here.
4. **The preview's folder.**
   - A. `changes: docs/preview/**`, and the instructions ask for the task's own folder.
   - B. Codeman narrows each run to `docs/preview/<plan name>/`, where the plan name is the plan file's name without `.md`, such as `2026-12-06-add-rate-limiting`. The `{{preview-path}}` placeholder gives it to the instructions.
   - **Recommendation: B.** A task then never changes another task's presentation. The folder's name matches its plan, so the plan and its presentation are easy to pair.
5. **The tools that make the media.**
   - A. What the runner has: Chrome for screenshots (WebP with a set quality, through the DevTools protocol) and for recordings (WebM, through `MediaRecorder`), plus Xvfb, Python and Node.js. ffmpeg and libwebp's tools are used when the repository's `setup` action installed them. The instructions forbid installing tools from the network. The docs show a `setup` action that installs `ffmpeg` and `webp` from Ubuntu's signed archive.
   - B. Codeman's `stage.yml` installs ffmpeg and libwebp for preview nodes.
   - **Recommendation: A.** B adds dependencies to Codeman for every repository. A lets each repository choose, and still works without them: stills in WebP, recordings in WebM as links.
6. **Whether preview may skip.**
   - A. Its statuses are `done`, `partial` and `blocked`: every task gets a presentation, an explanatory one when nothing is visual.
   - B. `skipped` is also allowed, with a reason, for changes too small to present.
   - **Recommendation: A**, since the request asks for a presentation of all work. A repository that wants to leave some tasks out gives the node a `when` ([checks and hooks](../tasks/checks-and-hooks.md)).

## Steps

1. **Plan.** This file. Done: reviewed, and its decisions answered on 2026-12-06.
2. **`max-bytes` in the contract.** `src/instructions.ts` reads and checks it; a repository's file may only lower it. `src/policy.ts` sums the kept changes, and the fix pass and the run comment say when a run is over. Done when unit tests cover parsing, narrowing, the fix pass message and the blocked outcome.
3. **The packaged stage.** `preview` in `PACKAGED_STAGES`. `stages/preview.md` sets `label: codeman:preview`, `routed: false`, `changes: docs/preview/**`, the statuses of decision 6 and `max-bytes: 4194304`. Its body tells the agent to:
   1. read the plan, its decisions, review's report and `git diff origin/{{default-branch}}...HEAD`;
   2. choose the form by the kind of work: screenshots of what can be photographed, recordings of what can be filmed, and for work with nothing visual, images and short animations rendered from HTML or SVG drafts that show the idea, its before and after, and its expected effects, with Mermaid diagrams where they help;
   3. run the repository's application when the presentation needs it, through the node's `before` commands;
   4. write `{{preview-path}}/README.md`: what changed, why, how to see it, its effects and its limits, with each media file captioned and given alt text;
   5. keep the media light, within set targets: at most 1280 px wide, WebP for stills, animated WebP of at most 15 s and 10 fps for short demonstrations, compressed MP4 or WebM only when a longer recording is needed; replace files in place on later runs, and delete the obsolete ones;
   6. use only the tools of decision 5;
   7. write the report with the media embedded by relative path.

   Done when `src/instructions.test.ts` loads it and the wiring checks pass.
4. **The task's folder.** The `{{preview-path}}` placeholder; preview's changes narrowed to that folder at runtime (`src/policy.ts`). Done when a unit test drops a file outside it.
5. **Media in the run comment.** `apply` passes the commit SHA and the committed paths to the run comment. The safe renderer (`src/text.ts` and `src/status.ts`) rewrites a relative image or video of the preview folder that the run committed, as decision 1 says. Fixed texts go in `src/i18n/en.ts` and `src/i18n/pt-BR.ts`. Done when unit tests cover an image, an animation, a video, a path outside the folder, a file not committed, and a URL that stays escaped.
6. **Template.** A commented `preview` node after review in `templates/codeman-task.yml`, with notes on `setup` and `before`. Done when `src/templates.test.ts` passes.
7. **Flow tests and e2e scenarios.** A flow test of a preview after review that commits an image and shows it in the run comment. The scenario `pipeline/custom-preview-after-review` writes outside the task's folder, so its own stage is renamed, keeping what it tests; a new scenario covers the packaged preview. Done when the unit and flow tests pass. Whether and where the e2e scenarios run is the maintainer's decision.
8. **Docs.** A new `docs/tasks/preview.md` (what it makes, the folder, the size limits, the tools, an example `setup` action, how the issue shows the media), listed in `docs/README.md`. Also updated: `docs/tasks/stages.md` (stages Codeman publishes besides the seven), `docs/tasks/stage-instructions.md` (files, `max-bytes`, `{{preview-path}}`), `docs/tasks/comments.md` (safe rendering), `docs/runs/changes.md` (the size check) and the glossary if it needs a term. Done when they match the code.
9. **Build.** `dist/` rebuilt; `npm test`, lint and typecheck pass.
10. **Check on GitHub.** On a private test repository, a task with the preview node shows its images in the issue to a maintainer who is signed in. Done when the maintainer confirms it. Waived by the maintainer on 2026-12-07: see Progress.
11. **Complete.** Set `completed`. Done on 2026-12-07.

## Out of scope

- Playing videos inline in the issue: GitHub plays only uploaded attachments, which have no public API.
- Storing media outside the repository, such as Git LFS, releases or Actions artifacts.
- Re-encoding the agent's media in Codeman's own jobs.
- Adding preview to the default pipeline, or making it routed.
- Changing what a blocked node after review does to the pull request.

## Progress

- Steps 1 to 9 are done on the branch `features/add-a-preview-stage`. `npm run lint`, `npm run typecheck`, `npm test` (1463 passed) and `npm run build` pass.
- Step 7, locally on 2026-12-06, with Docker and no profile: `pipeline/preview-after-review` and `pipeline/custom-stage-after-review` pass in the simulator. The suite on GitHub Actions has not run.
- Three details differ from the steps above, within the decisions:
  - `select` refuses a `preview` node that does not come after review, since it presents the work review passed (`src/pipeline.ts`, [what Codeman enforces](../tasks/pipeline.md#what-codeman-enforces-and-what-it-teaches)).
  - An image of the folder shows inline from its content's link (`blob/<commit>/<path>?raw=true`); any other link of the folder, a video or the `README.md`, goes to the file's page at the commit, which renders it, with its size.
  - The scenario `pipeline/custom-preview-after-review` is now `pipeline/custom-stage-after-review`, and its stage, and the unit tests' example of a stage of the repository's own, are called `showcase`.
- Committed as `2dfc5af`, which the upgrading entry names. On 2026-12-07, CI and the whole e2e suite passed on GitHub Actions for `features/add-a-preview-stage`.
- Step 10 was not run: on 2026-12-07 the maintainer chose to complete the plan without it. Whether a private repository's issue shows the images to a signed-in maintainer is still unverified; if a real repository shows a problem, the plan is reopened.

