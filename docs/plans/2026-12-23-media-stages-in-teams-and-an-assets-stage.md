---
status: completed
created_at: 2026-12-23T11:16:18-03:00
updated_at: 2026-12-23T19:40:00-03:00
commit: 3f94f4c
---

# Media stages in teams, and an assets stage

## Goal

Every stage that does the task's work can be a member of a [team](../tasks/teams.md), media stages included, beside the other members and on the same profile and pod when the maintainer configures it so. A new `assets` stage makes and refines every kind of media a task or another stage asks for: with the generators' tools when a profile serves them, and otherwise by other means, such as SVG or scripts. The route may choose the media stages and `assets`. A group's pod downloads a generator only once a run that may use it opens. The task template runs a dynamic team by default.

## Context

### Why a media stage cannot be a member today

Nothing in the generators or in the pods requires it. The exclusion is a validation rule that media stages inherited:

- `select` refuses as a member any stage of `PACKAGED_STAGES` (`parseTeamStages` in `src/pipeline.ts`). The rule comes from decision 13 of the [team mode plan](2026-12-02-team-mode.md). It was written when the packaged stages were roles a team cannot hold: `resolve-conflicts` and `merge`, and later `docs` and `preview`.
- The [plan for generators](2026-12-08-generate-images-video-audio-and-3d-on-pods.md) added the four media stages to `PACKAGED_STAGES`, so they were refused with the others. Yet they meet the rule's own reason: they work on the plan and commit their work, before review.
- What a team already supports:
  - a team agent gets its stage's generator tools beside the chat (`startGeneratorTools` in `src/steps/team-agent.ts`), and the pods of tools outside its instance (step 10b of the plan for generators);
  - the replay checks each member's commit against its own stage's contract, `max-bytes` and `max-file-bytes` included (`replayHistory` in `src/steps/apply.ts`);
  - a task holds one seat of a pod however many of its agents the pod serves. This holds even on a pod whose generators swap with its model, which takes one task at a time ([a group's pod](../inference/pods.md#a-groups-pod)).
- What a team lacks for them: the rendering of a media stage's files in the run comment (in `apply.ts`, beside `PREVIEW_STAGE`). Single nodes get it; members' sections do not.

### The merge agent

Every team already runs one merge agent, the `merge` stage, beside its members. It integrates their commits as they land and resolves conflicts. A team cannot list `merge` as a member because it is already there: a second agent of the same stage would share its user, socket and record key.

### What a pod loads, and when

- **Loading is already on demand.** The gateway's supervisor starts a family's generator server at its first job, and the server loads each model at its first job ([the supervisor](../inference/pods.md#the-supervisor), [the generator server](../inference/generator-server.md#starting-and-stopping)). `--preload` exists but is not the default.
- **Downloads are not.** The gateway's [third stage](../inference/pods.md#the-third-stage) downloads Python, every family's wheels and every model of the group as soon as the pod starts. It runs in the background while the primary engine starts and serves. A generator no run asks for still costs its download and its disk space. It also shares bandwidth with the primary's own download.
- **Coexist or swap** is decided by `open-key` before the pod, from the generators' measured peaks. It does not depend on when downloads happen.

### `min-stages` and `max-stages`

- When unset, they set no bound: no lower and no upper bound (`applies` in `src/settings.ts`). This is already the default the maintainer asks for.
- When written, each must be a whole number from 1 to 10 (`MAX_STAGES`). A team has no cap on members (decision 34 of the [team mode plan](2026-12-02-team-mode.md)), so a team of 11 stages at once cannot be named.
- Neither caps how many agents share a profile. That is set by:
  - `concurrency`, which counts instances, never agents;
  - the pod's parallel requests: requests beyond them wait in the gateway's queue.

### Constraints

- Several items change public interfaces:
  - which members `select` accepts;
  - which stages are routed;
  - the bounds of the settings;
  - a new packaged stage;
  - what a media stage does without its tool;
  - the template's default pipeline.

  The maintainer reviewed them on 2026-12-23.
- The maintainer chooses the side effects of a configuration and is responsible for them. Examples are a swap pod pausing the language model during a generation, queues, and cost. Codeman documents these effects and does not refuse them.

## Decisions

Answered by the maintainer on 2026-12-23.

1. **Which stages a team accepts.** **Answer:** every stage except `plan`, `route` and `review`, which hold the task's loop. Three more stay out:
   - `merge`, which is already the team's own merge agent;
   - `resolve-conflicts`, whose real merge commit with the default branch the team's replay cannot recreate;
   - `preview`, which must come after review while a team comes before it.

   `docs`, the media stages, `assets` and the repository's own stages may be members.
2. **A media stage without its tool.** This applies everywhere, to single nodes and members. **Answer:** the agent still runs, with a warning in the job's log and in the issue's run comment, in these cases:
   - no generator profile serves the stage;
   - a tool's pod could not open;
   - the tools' server could not start.

   Its instructions encourage it to make the media by other means: synthesis by code, SVG, HTML rendered by the runner's headless Chrome, or other tools on the system. When none of these can give work of acceptable quality, it reports the limitation (`partial` or `blocked`) and names the tools that would help. The errors that ended the run before the agent started go away.
3. **Routing and dynamic teams.** **Answer:** `assets`, `image`, `video`, `audio` and `model-3d` become routed. `docs`, `preview` and `resolve-conflicts` stay unrouted. A declared `docs` node must run; `preview` runs after review; `resolve-conflicts` depends on a merge check.
   - A dynamic team's possible members become every built-in or packaged routed stage that has no node of its own.
   - Upgrade impact: an existing media node after a route now runs only when the route chooses it.
4. **`min-stages` and `max-stages`.** **Answer:** they stay unset by default, with no bound. The upper limit of 10 is lifted: any whole number from 1.
5. **When a group's pod downloads its generators.** **Answer:** when a run that may use them opens on the pod.
   - `open-key` passes each run's tool kinds to the gateway.
   - The gateway downloads, checks and installs the families and models of those kinds once, in the background, while the agent works.
   - A job waits for the downloads it needs.
   - Loading into memory stays at the first job.
6. **What `assets` may change.** **Answer:** the media formats widely used across fields, from the research below. Every extension listed is media-only, and none also names code or configuration. The byte limits are those of `video`: 64 MiB a file and 64 MiB a run. A repository narrows the list by overriding the stage's contract in `.codeman/stages/assets.md`. A built-in's contract can only be narrowed, so a stage of the repository's own, under another name, widens it (corrected on 2026-12-23 to match the code).
   - The scripts it writes to synthesize media stay in its temporary directory. Its report says how each file was made.

   | Category | Extensions |
   | --- | --- |
   | Images | `png jpg jpeg gif webp avif jxl ico icns bmp tif tiff tga heic heif dpx` |
   | Layered sources | `psd psb xcf kra ora afphoto afdesign sketch fig` |
   | Vector | `svg svgz eps ai` |
   | RAW photos | `dng cr2 cr3 nef arw raf orf rw2 xmp` |
   | HDR and textures | `exr hdr ktx2 ktx basis dds` |
   | Color | `cube 3dl icc icm ase aco` |
   | Publishing | `indd idml epub` |
   | Fonts | `woff2 woff ttf otf ttc` |
   | Animation | `apng lottie riv aseprite` |
   | Video | `mp4 m4v webm mov mkv avi ogv mpg mpeg m2ts mxf` |
   | Video projects | `otio fcpxml aep prproj` |
   | Subtitles | `srt vtt ass ssa ttml dfxp sbv scc` |
   | Audio | `wav mp3 ogg oga opus flac aac m4a aif aiff caf weba` |
   | Music and audio projects | `mid midi sf2 sfz dawproject als flp rpp aup3` |
   | 3D | `glb gltf usd usda usdc usdz fbx obj mtl dae abc stl ply 3mf x3d vrm vox blend mtlx` |
   | Other | `tmx ldtk h5p` |

   - Left out as ambiguous: `.json`, as used by Lottie (use `.lottie`), `.bin` (use `.glb`), `.pdf`, `.ts`, `.tsx`, `.mod`, `.xml`, `.html` and `.zip`. A repository adds them through the override, scoped to a folder.
   - Sources: MDN's image, container and video codec guides; the Unity, Godot, Unreal and Blender import pages; Khronos on KTX 2.0; and the dotLottie specification.
7. **`assets` and the four media stages.** **Answer:** the four specialists stay, beside `assets` as the generalist. They become team members and routed stages, and take decision 2's behavior.
8. **`assets` without a generator.** **Answer:** its agent always runs, as decision 2 says. It uses tools of every kind that profiles serve it.
9. **The template's default pipeline.** **Answer:** `templates/codeman-task.yml` runs, uncommented:

   ```text
   plan → route → merge-check → resolve-conflicts → a dynamic team → docs → review → preview
   ```

   - The team takes `stages: ${{ needs.route.outputs.stages }}`.
   - A commented single-stage node, `code`, keeps the example of `setup`, `runner`, `instructions`, `changes`, `before`, `after` and `after-attempts`, and says how to use single nodes instead of the team.
   - Consequence: every routed leg runs a merge agent beside the members the route chose, so the template's default costs one more agent per leg. The template version stays 7: this only changes what a new copy holds.

## Steps

1. **Plan.** This file. Done: reviewed, and its decisions answered on 2026-12-23.
2. **Members** (decision 1). `select` accepts every stage that commits work, except `plan`, `route`, `review`, `merge`, `resolve-conflicts` and `preview`. Each refusal gives its reason. Done when `src/pipeline.test.ts` covers a team with a media stage, with `assets`, with `docs` and with a stage of the repository's own, plus each refusal.
3. **Routing** (decision 3). The contracts of `assets` and the media stages say `routed: true`. Each `description` is what the route reads. A dynamic team's possible members are the routed built-in and packaged stages without a node of their own. The route's prompt lists them. Done when `src/pipeline.test.ts` and the route's tests cover a routed media node, a dynamic team that may run `assets`, and `docs` staying unrouted.
4. **Without a tool** (decision 2). Remove the failures that `mediaToolsProblem` drives in `src/steps/agent.ts`, `src/steps/keys.ts` and the team's agent job, and give a warning in the log and in the run comment instead. The agent's prompt says which tools are missing and why. The media stages' instructions and `assets`' say what to do without them. Done when tests cover a single media node and a media member without a tool, and one whose tool's pod could not open, each running its agent with the warning.
5. **The run comment** (decision 1). A media member's section, and an `assets` run's, render their files as a single media node's do. Done when `src/steps/apply.test.ts` covers it.
6. **Settings** (decision 4). `min-stages` and `max-stages` take any whole number from 1. Done when `src/settings.test.ts` covers 1, 11 and 0.
7. **The `assets` stage** (decisions 6 to 8). Add `stages/assets.md` with its contract and instructions. Its agent:
   - reads the plan's requests, and the other members' requests through the team chat when in a team;
   - chooses, file by file, between a generator and synthesis;
   - refines each file;
   - saves it where the repository keeps its assets;
   - reports how each file was made.

   `assets` joins `PACKAGED_STAGES`, not `MEDIA_STAGES`. Done when the stage, instruction and tool tests cover its contract and its tools of several kinds.
8. **Downloads per run** (decision 5).
   - `open-key` gives each run's tool kinds to the gateway when it opens the run.
   - The gateway prepares the families and models of those kinds once, in the background.
   - A job waits for what it needs.
   - The disk check runs per download.
   - The pod's settings hash and the coexist or swap decision do not change.

   Done when the gateway's tests cover:
   - a run that triggers one family's download;
   - a second run of the same kinds that triggers none;
   - a job that waits for its model;
   - a download that fails for one family alone;
   - a run without tools that downloads nothing.

   Done: also a job that triggers its own preparation when no run asked for it. A family's server now checks a model's directory when the model loads, so it can start before all its models are downloaded.
9. **The template** (decision 9). Done when `src/templates.test.ts` and the pipeline's checks accept the new default, and its comments match.
10. **Docs.** Update:
    - `docs/tasks/teams.md`: members, a media member, one group's pod serving the team's agents and its generators, and a swap pod's side effects;
    - `docs/tasks/media-stages.md`: routing, members, the behavior without a tool, and an `assets` section;
    - `docs/tasks/stages.md` and `docs/tasks/pipeline.md`;
    - `docs/settings/profiles.md`: the bounds;
    - `docs/inference/pods.md`: the third stage per run;
    - `docs/glossary.md`;
    - `docs/installation/upgrading.md`.

    Done when they match the code. Done: `assets` got its own page, `docs/tasks/assets-stage.md`.
11. **Build.** Rebuild `dist/`. `npm run lint`, `npm run typecheck` and `npm test` must pass. The maintainer decides whether the e2e suite runs, and where. Done: 1,896 Node tests and the generator server's 69 Python tests pass.
12. **Complete.** Set `completed`. Done on 2026-12-23.

## Taken while implementing (2026-12-23)

Not asked; recorded for the review.

- **The tests' pipeline.** Unit tests and e2e scenarios run their scripted agents on the previous default pipeline, frozen in `src/testing/classic-codeman-task.yml`. No e2e scenario runs the new default template yet.
- **The dynamic team's order:** web, design, image, video, audio, model-3d, assets, code, test.
- **A template team needs the route directly** (`needs: [route, resolve-conflicts]`): a job reads only the outputs of the jobs its own `needs` lists.
- **SVG in the run comment** shows as a link, not inline: the comment embeds WebP, PNG, JPEG, GIF and AVIF only.

## Follow-ups

For the maintainer to decide:

- **A failed route widens a dynamic team.** When the routing agent fails, a dynamic team runs every possible member (`roundMembers` in `src/rounds.ts`): with the template's default, nine members and the merge agent, where four ran before. Each media stage and `assets` reports `skipped` when the plan asks for none of its media, but still costs an agent run. One option is to run only web, design, code and test after a failed route. Decided on 2026-12-23: a failed route blocks the task, in every pipeline ([plan for a failed route that blocks the task](2026-12-23-a-failed-route-blocks-the-task.md)).
- **A GitHub fact without its page.** Done on 2026-12-23, as the maintainer asked: [the `needs` context](../web/github/contexts-reference.md#needs-context), linked from the teams page.

## Out of scope

- Letting a repository change the `routed` flag of a packaged stage.
- Routing a stage of the repository's own that has no node, through a dynamic team.
- Widening the four media stages' formats: each stays bound to its generators' outputs.
- Deriving a pod's parallel requests from a team's size (decision 5 of the [plan for profiles by team size](2026-12-07-profiles-by-team-size.md)).
- Changing how coexist or swap is decided, or the generators' manifest.
- Admitting a task by the seats of its tools' pods (the known limitation in [concurrency](../settings/profiles.md#concurrency)).
