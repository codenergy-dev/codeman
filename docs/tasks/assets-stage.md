# The assets stage

`assets` is the generalist among the stages that make media. Its agent makes and refines every kind of media a task, or another stage, asks for: images, vector art, icons, fonts, textures, video, subtitles, audio, music and 3D models, among others. It uses the [generator tools](generator-tools.md) of every kind that profiles serve it, and other means, such as SVG or scripts, for the rest. The four [media stages](media-stages.md) stay the specialists of one kind each. This page says what `assets` may change, how to add it, and how to change its contract ([plan for media stages in teams](../plans/2026-12-23-media-stages-in-teams-and-an-assets-stage.md), decisions 6 to 8).

## What it does

| | `assets` |
| --- | --- |
| Instructions | [`stages/assets.md`](../../stages/assets.md) |
| Label | `codeman:assets` |
| Routed | Yes: the route chooses whether it runs, from its `description` |
| Statuses | `done`, `skipped` when nobody asks for a file, `partial`, `blocked` |
| Each file, at most | 64 MiB |
| A run, at most | 64 MiB, all files together |
| Tools | Those of every kind a generator profile serves it; none needed |

Its agent:

1. lists the files the plan asks for, and in a [team](teams.md#media-members) those the other members ask for through the chat;
2. chooses, file by file, between a generator tool and other means: SVG, HTML, CSS or a canvas rendered with the runner's headless Chrome, scripts, and programs on the system or installed in its home, such as ImageMagick, `ffmpeg`, `espeak-ng` or Blender;
3. keeps its scripts, pages and intermediate files in a temporary directory, never in the repository;
4. refines each file, up to three attempts, and saves it where the repository keeps its assets;
5. reports how each file was made: the tool and its brief, or the means used instead.

When its tools cannot reach the quality a file needs, it reports `partial` or `blocked`, and names the tools that would help.

## What it may change

Media files only, at any depth (`.gitignore` syntax): 128 extensions, each of which names media alone, never code or configuration.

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

Left out, because they also name code, data or documents: `.json`, as Lottie uses it (use `.lottie`), `.bin` (use `.glb`), `.pdf`, `.ts`, `.tsx`, `.mod`, `.xml`, `.html` and `.zip`.

## Add it to the pipeline

- **In a dynamic team,** as in the [template](../../templates/codeman-task.yml), `assets` is already a possible member when it has no node of its own: the route chooses it ([dynamic teams](teams.md#dynamic-teams)).
- **In a fixed team,** list it in `stages`, such as `stages: design assets code`.
- **In a node of its own,** after the route and before review, as a [media node](media-stages.md#add-one-to-the-pipeline), with `stage: assets`.

To give it tools, add generator profiles whose `stages` names `assets`, one per kind, in the [group](../settings/profiles.md#groups) of the profile that serves its agent, or on a [tool's pod](../inference/pods.md#a-tools-pod). The [team's example](teams.md#one-pod-for-the-team-and-its-generators) gives it image and speech tools.

## Without its tools

`assets` always runs, as a media stage does ([without its tools](media-stages.md#without-its-tools)):

- **Its task file** always has a `## Your generator tools` section: the kinds it has in the run, and those it lacks, with why.
- **A warning,** in the job's log and in the run comment, names each kind a profile serves it that is not available: its pod could not open, or its tool could not start.
- **Without any generator profile,** it gets no warning: it makes every file by other means.

## Change its contract

A repository's `.codeman/stages/assets.md` overrides or extends the built-in, as for any built-in stage ([stage instructions](stage-instructions.md#the-contract)):

- Its `changes` narrow the list, such as to `assets/**/*.svg` and `assets/**/*.woff2`: a path must match the built-in's patterns and the file's. A node's `changes` narrow it too, such as to `public/media/**`.
- Its `max-file-bytes` and `max-bytes` may lower the limits, never raise them.
- Its `statuses` may narrow them, but `done`, `partial` and `blocked` stay.
- Its label and `routed` stay Codeman's.

> [!NOTE]
> No file widens the list. For an extension it leaves out, such as `.json` animations under `assets/lottie/`, write a [stage of your own](stage-instructions.md#new-stages) under another name, with its own `changes`, and give it a node or a fixed team.

Its files show in the issue as a media stage's do ([how the issue shows its files](media-stages.md#how-the-issue-shows-its-files)).
