---
status: in progress
created_at: 2026-12-24T15:30:00-03:00
updated_at: 2026-12-24T15:30:00-03:00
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

## Steps

1. **Plan.** This file.
2. **Sources.** Save the advisory's OSV.dev record in `docs/web/osv/`, and transformers 5.27.1's PyPI page in `docs/web/pypi/`, with a command, as their tools say. Done when both pages exist.
3. **Audit.** Check transformers 5.27.1 and every package that moves with it:
   - license;
   - maintainers;
   - attestation;
   - advisories on OSV.dev;
   - its declared requirements against the locked `huggingface-hub`, `tokenizers` and `safetensors`.

   Done when the [dependencies](../development/dependencies.md) page records it, in its audit log and its tables.
4. **Relock.** Run `scripts/lock-generators.ts` so transformers is 5.27.1 in each lock that holds it. Keep every other package at its locked version, unless transformers requires another one, and record each that moves. Done when `generators/locks/` and `generators/manifest.json` hold 5.27.1, and the diff moves no package that the upgrade does not explain.
5. **Generator server.** Run the server's Python tests (`cd generators/server && python3 -I -B -m unittest discover -s tests -t .`), on the new tree where they import it. Done when they pass. If TripoSR's patches or VoxCPM2 break on 5.27.1, try 5.25.1, the first release with the fix, and record why.
6. **E2E.** Run the `generators` scenarios locally that install the diffusers or TripoSR family, with `--down`. Done when they pass.
7. **Docs.** The [dependencies](../development/dependencies.md) page names 5.27.1 wherever it states the version locked today, and keeps the history. Add an [upgrading](../installation/upgrading.md) entry if a repository must do anything. Done when no page states 5.24.1 as the version locked today.
8. **Build.** `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` pass, and `dist/` is current. Done when all pass.
9. **Complete.** Set `completed`. Then the maintainer runs the pod check again.

## Out of scope

- Moving the rest of the generators' tree to newer releases.
- Exceptions to the release policy.
- The engines' images and their own Python trees.
