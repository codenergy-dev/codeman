---
status: completed
created_at: 2026-12-24T15:30:00-03:00
updated_at: 2026-12-24T17:45:00-03:00
commit: e5bc78d
---

# Upgrade transformers in the generators' locks

## Goal

A group's pod with generators passes the release policy again: the generators' locks pin transformers 5.27.1, which fixes GHSA-p9cj-vqc4-6qf6, in place of 5.24.1.

## Context

- **What failed:** the E2E workflow's pod check (run 51641224119, 2026-12-24, `check=pod`, `provider=runpod`, `pod-checks=generate`, `generate-kinds=image`) stopped before creating a pod. It logged `generate.start result=blocked error=ReleaseBlocked advisories=GHSA-p9cj-vqc4-6qf6`, and spent nothing.
- **The advisory:** GHSA-p9cj-vqc4-6qf6 (CVE-2026-145808, high) affects transformers before 5.25.0. The `transformers serve` command does not enforce its `force_model` pin, so an unauthenticated client may load any model. OSV.dev published it on 2026-12-06 and modified it on 2026-12-22.
- **Where it blocks:** the locks of the diffusers and TripoSR families pin `transformers==5.24.1`, on CPU and `cu130` (`generators/locks/`). The release policy blocks a high advisory without an exception (`src/inference/release-policy.ts`), so no group pod with these generators starts. `main` holds the same locks.
- **The version:** 5.27.1, uploaded 2026-12-11, is the latest release at least 7 days old, the policy's minimum age, as the dependencies page asks of a pinned release.
- **The risk:** TripoSR's patches and VoxCPM2 reach into transformers' internals ([dependencies](../development/dependencies.md)).

## Decisions

Answered by the maintainer on 2026-12-24:

- Upgrade transformers rather than add an exception.
- Work on the branch `features/media-stages-in-teams-and-an-assets-stage`, in a plan of its own.
- Run the e2e scenarios this needs locally.

Approved by the maintainer on 2026-12-24, after implementation: `kernels` 0.19.3 and `tomlkit` 0.15.3, which transformers 5.27.1 requires, join the locks; the generator server keeps `USE_HUB_KERNELS=NO` (see Taken while implementing).

## Steps

1. **Plan.** This file.
2. **Sources.** Save the advisory's OSV.dev record in `docs/web/osv/`, and transformers 5.27.1's PyPI page in `docs/web/pypi/`, with a command, as their tools say. Done when both pages exist.
   - **Done on 2026-12-24.** Also the PyPI pages of `kernels` 0.19.3 and `tomlkit` 0.15.3, the OSV.dev record of the Pillow advisory the policy now warns of, and transformers' `hub_kernels.py` and `modeling_utils.py` at `v5.27.1`, in `docs/web/transformers/`.
3. **Audit.** Check transformers 5.27.1 and every package that moves with it:
   - license;
   - maintainers;
   - attestation;
   - advisories on OSV.dev;
   - its declared requirements against the locked `huggingface-hub`, `tokenizers` and `safetensors`.

   Done when the [dependencies](../development/dependencies.md) page records it, in its audit log and its tables.
   - **Done on 2026-12-24.** Apache-2.0, the same 6 owners, attested, no advisory. `kernels` 0.19.3 (Apache-2.0, attested, a Rust extension whose crates are permissive but two MPL-2.0) and `tomlkit` 0.15.3 (MIT, no attestation) come with it; no advisory, no install script. Codeman's release policy, run on every generator against PyPI, PyTorch's index and OSV.dev: no block; one warning, a moderate Pillow advisory without a fix, published 2026-12-22, which the server does not reach. Recorded with the finding on Hub kernels.
4. **Relock.** Run `scripts/lock-generators.ts` so transformers is 5.27.1 in each lock that holds it. Keep every other package at its locked version, unless transformers requires another one, and record each that moves. Done when `generators/locks/` and `generators/manifest.json` hold 5.27.1, and the diff moves no package that the upgrade does not explain.
   - **Done on 2026-12-24.** transformers 5.24.1 → 5.27.1, `kernels` 0.19.3 and `tomlkit` 0.15.3 added, in all four locks; nothing else moved, models and TripoSR's sources unchanged. The script took 2.5 minutes.
5. **Generator server.** Run the server's Python tests (`cd generators/server && python3 -I -B -m unittest discover -s tests -t .`), on the new tree where they import it. Done when they pass. If TripoSR's patches or VoxCPM2 break on 5.27.1, try 5.25.1, the first release with the fix, and record why.
   - **Done on 2026-12-24.** 69 tests pass (`USE_HUB_KERNELS` included). The spot image with the new `cpu` locks imports TripoSR's patched code and VoxCPM2's modules offline; the [spot tests](../development/generator-server.md#spot-tests-on-cpu), with the e2e mirror's files, passed every job: TripoSR loads `model.ckpt` with the renamed ViT keys and makes meshes, BiRefNet included; FLUX.2 klein, Wan, the tiny VoxCPM2 and the fake music succeed. The diffusers run then fails its last assertion, that `/unload` names all four models: `spot/run.py` predates the server's one model per process (`86c28bf`), which unloads only the last; not a transformers break, left as it is.
6. **E2E.** Run the `generators` scenarios locally that install the diffusers or TripoSR family, with `--down`. Done when they pass.
   - **Done on 2026-12-24.** The seven that start a group's pod with a family, with `--down`: 7 passed, 0 failed (`assets-in-a-team` 470.5 s, `group-swaps` 291.7 s, `image-generate-and-edit` 255.8 s, `mesh-from-an-image` 315.0 s, `openrouter-agent-pod-tool` 245.4 s, `speech-and-music` 466.0 s, `video-from-an-image` 446.0 s). The two OpenRouter group scenarios install nothing and were not run.
7. **Docs.** The [dependencies](../development/dependencies.md) page names 5.27.1 wherever it states the version locked today, and keeps the history. Add an [upgrading](../installation/upgrading.md) entry if a repository must do anything. Done when no page states 5.24.1 as the version locked today.
   - **Done on 2026-12-24.** The [dependencies](../development/dependencies.md) page: the audit log, the trees' resolution (step 8), the family and summary tables, each dependency, a [Hub kernels](../development/dependencies.md#hub-kernels) section, VoxCPM2, TripoSR's patches and the re-lock procedure; [the generator server](../inference/generator-server.md) names `USE_HUB_KERNELS`. No upgrading entry: the locks ship with Codeman's commit, and no repository does anything.
8. **Build.** `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` pass, and `dist/` is current. Done when all pass.
   - **Done on 2026-12-24.** Lint (403 files) and typecheck pass; `npm test`: 1,920 tests, 1,909 pass, 11 skipped, none fail. `dist/gateway.js` embeds the generator server, so it changes with `USE_HUB_KERNELS`.
9. **Complete.** Set `completed`. Then the maintainer runs the pod check again.
   - **Done on 2026-12-24.** The live pod check is the maintainer's: it is the only test of `USE_HUB_KERNELS` on a GPU.

## Taken while implementing

- **What moves with transformers:** every release with the fix, 5.25.0 to 5.27.1, requires `kernels>=0.19.1,<0.20` and `huggingface-hub>=2.4.0`. The locks hold `huggingface-hub` 2.5.0, `tokenizers` 0.23.3 and `safetensors` 0.8.0, which satisfy it, so only `kernels` and its one new requirement, `tomlkit`, join both families' trees. 5.25.1 would bring the same two, so it is no fallback for them.
- **The lock script holds the rest:** `scripts/lock-generators.ts` takes the committed locks' versions as constraints of its PyPI pass, but for the packages a requirement pins, so a relock moves only what a changed requirement needs. `UPLOADED_PRIOR_TO` moves to 2026-12-17, 7 days before the lock, which admits transformers 5.27.1 (2026-12-11); the two new packages resolve at that cutoff.
- **Hub kernels stay off:** from 5.25.0, with `kernels` installed, `from_pretrained` defaults to `use_kernels=True`, which on CUDA replaces layers such as RMSNorm with compiled kernels it downloads from the Hub (`kernels-community/*`), at no revision Codeman pins. 5.24.1 defaulted to `False`. The generator server adds `USE_HUB_KERNELS=NO` to its offline environment, which keeps 5.24.1's behavior: no code from the Hub, no network at run time. The CPU e2e suite cannot show it, since no Hub kernel maps to CPU.
- **Sources:** the PyPI pages of `kernels` and `tomlkit` are recorded too, as for every package the audit names.

## Out of scope

- Moving the rest of the generators' tree to newer releases.
- Exceptions to the release policy.
- The engines' images and their own Python trees.
