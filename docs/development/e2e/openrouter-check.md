# The OpenRouter check

The suite's fake OpenRouter follows OpenRouter's pages. The OpenRouter check calls the real one: [`e2e/live/openrouter.ts`](../../../e2e/live/openrouter.ts) makes one image, one video and one speech through the generator tools' own OpenRouter client ([`src/tools/openrouter.ts`](../../../src/tools/openrouter.ts)), to find where the pages are wrong (decision 15 of the [plan for generators](../../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md)).

> [!WARNING]
> It costs money. Ask the maintainer before running it; they decide whether and where it runs.

## What it does

1. Checks its input, and never repeats a wrong one.
2. Reads the key's state with the key itself ([get current API key](../../web/openrouter/get-current-api-key.md)). It refuses a management key, and a key whose remaining limit is not above 0 and at most 1 USD. OpenRouter refuses what would pass the limit, so the run cannot spend more, whatever it asks.
3. For each kind, builds the tool from the model's entry in OpenRouter's public catalog, and calls it with the cheapest values the tool's schema offers: the shortest duration, the lowest resolution, the first voice.
4. Reads the file's format from its bytes, and, for a video, the codecs of its tracks, from each track's first sample entry (`avc1`, `hvc1`, `av01`, `mp4a`…).
5. Reads the key's usage after each job, every 10 seconds up to 9 times, until it moves: `counted=true` when the job counts against the key's limit.

| Kind | Model | Asked |
| --- | --- | --- |
| `image` | `black-forest-labs/flux.2-klein-4b` | One square PNG: one of its two providers does not write WebP (2026-12-10) |
| `video` | `alibaba/wan-3.0` | 2 seconds at 480p, 0.05 USD a second in its catalog on 2026-12-09 |
| `speech` | `hexgrad/kokoro-82m` | One sentence, as MP3 |

`OPENROUTER_MODELS` in [`openrouter-check.ts`](../../../e2e/live/openrouter-check.ts) names them.

## Run it

1. Create an OpenRouter API key, not a management key, with a limit that leaves at most 1 USD, such as 1 USD a day. The account must not require zero data retention: OpenRouter refuses every generation then ([OpenRouter](../../inference/openrouter.md#their-output)).
2. Put it in the environment, without it reaching the shell's history:

   ```sh
   read -rs CODEMAN_OPENROUTER_API_KEY && export CODEMAN_OPENROUTER_API_KEY
   ```

3. Run it:

   ```sh
   node e2e/live/openrouter.ts --kinds=image,video,speech
   ```

`--kinds=<list>`, or `CODEMAN_OPENROUTER_CHECK_KINDS`, takes `image`, `video` and `speech`, each once; all three by default. It exits 0 when every kind passes, 1 otherwise, and 2 on a wrong input.

## From the workflow

```sh
BRANCH=features/my-change   # the branch to check
gh workflow run e2e.yml --ref "$BRANCH" -f check=openrouter -f openrouter-kinds=image,video,speech
```

- **The key:** the secret `CODEMAN_OPENROUTER_API_KEY` of the `E2E` environment, a regular OpenRouter API key, used only by Codeman's code outside the jail. The check's refusal of a management key, or of more than 1 USD left, is its own rule. Only the `openrouter` job names the environment, and only its step that runs the check gets the key; `npm ci` runs before, without it. The job never gets the management key.
- **One at a time:** the job's `concurrency` group is `openrouter-check`.
- **Output:** only allowlisted lines, as the [pod check's](suite.md#what-it-prints), prefixed `[openrouter-check]`, and no artifact. [`e2e/workflow.test.ts`](../../../e2e/workflow.test.ts) holds these rules.

## What it prints

Never the key, a job's ID or a URL: the key is masked first, and the signed URLs of the results stay in the tools' client. Amounts of usage are in millionths of a USD, since a speech costs that little.

```text
[openrouter-check] inputs result=pass openrouter_kinds=image,video,speech
[openrouter-check] key result=pass limit_remaining_usd=1 usage_micro_usd=0
[openrouter-check] image result=pass kind=image model=black-forest-labs/flux.2-klein-4b format=png bytes=48210 generate_s=6.2 cost_micro_usd=14000 usage_before_micro_usd=0 usage_after_micro_usd=14000 counted=true
[openrouter-check] video result=pass kind=video model=alibaba/wan-3.0 format=mp4 bytes=812345 generate_s=95.4 duration_s=2 resolution_p=480 codecs=avc1,mp4a cost_micro_usd=100000 usage_before_micro_usd=14000 usage_after_micro_usd=114000 counted=true
[openrouter-check] speech result=pass kind=speech model=hexgrad/kokoro-82m format=mp3 bytes=20480 generate_s=3.1 cost_micro_usd=120 usage_before_micro_usd=114000 usage_after_micro_usd=114120 counted=true
[openrouter-check] done result=pass total_s=150.2 spent_micro_usd=114120
```

The figures above are an example, not a measure.
