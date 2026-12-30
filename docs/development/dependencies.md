# Dependencies

Every dependency is audited before it is added (see `AGENTS.md`). This page records what Codeman uses, why, and the result of the last audit. Update it whenever a dependency is added, removed or upgraded.

## Inventory

| Dependency | Kind | Version and pin | Why | Last audit | Open findings | Details |
| --- | --- | --- | --- | --- | --- | --- |
| `@actions/core` | npm, runtime | 3.0.1 | Inputs, logging, failure reporting, the OIDC token | 2026-09-23 | None reported by `npm audit` | [Runtime](#runtime) |
| `@actions/github` | npm, runtime | 9.1.1 | Octokit with pagination | 2026-09-23 | None reported by `npm audit` | [Runtime](#runtime) |
| `typescript` | npm, development | 6.0.3 | Type checking | 2026-09-23 | None reported by `npm audit` | [Development](#development) |
| `@types/node` | npm, development | 24.13.6 | Node.js types | 2026-09-23 | None reported by `npm audit` | [Development](#development) |
| `esbuild` | npm, development | 0.28.2 | Bundles the action and the gateway | 2026-09-23 | None reported by `npm audit` | [Development](#development) |
| `@biomejs/biome` | npm, development | 2.5.14 | Lint and format | 2026-09-23 | None reported by `npm audit` | [Development](#development) |
| `yaml` | npm, development | 2.9.1 | Parses the e2e suite's scenarios, the templates and Codeman's workflows, in `e2e/` only | 2026-10-20 | One maintainer, no provenance attestation, accepted | [Development](#development) |
| GitHub Actions, 5 | Actions | Full commit SHA | CI, the target repository's workflow | Not recorded | None recorded | [GitHub Actions](#github-actions) |
| GitHub, OpenRouter, npm registry and the other APIs | Services | Not pinned | What Codeman calls with `fetch` or the packages | Not recorded | None recorded | [External services](#external-services) |
| OpenCode | Harness, downloaded | 1.18.32, by npm integrity | Runs the agent | Advisories checked 2026-09-24 | CVE-2026-88624, accepted | [Agent harness](#agent-harness-opencode) |
| Runpod REST API v2 | Service | v2 | The GPUs of pods and Serverless | 2026-10-03 | Keys never expire and have no spending limit | [Runpod](#runpod) |
| SaladCloud API | Service | `https://api.salad.com/api/public`, not versioned | The GPUs of Salad pods | 2026-10-29 | The key is a user's, reaching all their organizations; hosts are third parties' PCs; no billing API | [Salad](#salad) |
| Ollama | Engine, its official image in the catalog | 0.40.10, by index digest; 0.35.1 in Codeman's retired pod image | Serves models on Ollama pods | 2026-10-30 | 9 without a fix, each an exception with its reason: loopback only. 0.35.1's binary: 50 high, fixed in 0.40.10 | [Ollama](#ollama) |
| vLLM | Engine, its official image in the catalog | 0.32.0, by index digest; 0.31.0 in Codeman's retired pod image | Batches requests whatever the model | 2026-10-30 | 0.31.0: 2 high, fixed in 0.32.0. 0.32.0: no advisory; its image's 22 high or critical OS and Python findings accepted, off the pod's path; 4 more in `pyasn1`, found on 2026-11-04, accepted on 2026-11-24: a pod's vLLM decodes prompts and the model's files, not ASN.1 from others, and Python's TLS is OpenSSL's; its `certifi`'s trust in the compromised emSign root mitigated: vLLM starts on Node.js's roots | [vLLM](#vllm-in-codemans-vllm-pod-image) |
| Node.js for pods | Runtime, downloaded by the bootstrap | 24.22.1, linux-x64 tarball by SHA-256, in the catalog | Runs the gateway in pods started from official images | 2026-10-30 | None: the release removes the compromised emSign root | [Node.js for pods](#nodejs-for-pods) |
| OSV.dev API | Service | v1, not pinned | The advisories of the pinned releases, on every run on a pod | 2026-11-24 | None recorded | [OSV.dev](#osvdev) |
| Trivy | Maintainer tool, in a container | 0.76.1, by index digest | Scans an image's packages before it is pinned (`scripts/scan-image.sh`) | 2026-10-30 | None for 0.76.1 | [Trivy](#trivy) |
| Hugging Face Hub API | Service | One route | Checks a vLLM pod's model | 2026-10-13 | None recorded | [Hugging Face](#hugging-face) |
| Runpod's vLLM worker | Image, chosen by a maintainer | `runpod/worker-v1-vllm:<version>` | Serverless endpoints | 2026-10-03 | None recorded | [Runpod's vLLM worker](#runpods-vllm-worker) |
| Codeman's pod images, on `node:24.22.1-bookworm-slim` | Images, Codeman's own, retired | The last published from `f00d362`, no longer built | What pods ran before the official images | 2026-10-29 | None recorded | [Codeman's pod images](#codemans-pod-images) |
| Cloud Firestore, STS, IAM Credentials | Services | REST API v1 | The backend | 2026-10-07 | None recorded | [Cloud Firestore](#cloud-firestore-in-a-firebase-project) |
| Firestore's emulator | Test tool, in the e2e emulator image | v1.22.0 by SHA-256, on `eclipse-temurin:21.0.12_8-jre-noble` by digest | The store's tests and the e2e suite | 2026-10-20 | None recorded | [Firestore's emulator](#firestores-emulator) |
| The local runner image, on `ubuntu:resolute-20261105.1` | Image, Codeman's own, local only | Base images by digest; Ubuntu's packages not pinned | Runs the tests that need GitHub's runner on a developer's machine | 2026-11-25 | None recorded | [The local runner image](#the-local-runner-image) |
| act | Test tool, on the developer's machine and the e2e workflow's runner | 0.2.89, Homebrew's bottle; on the runner, the release's file by SHA-256 | Runs the real templates and Codeman's workflows for the e2e smoke scenarios | 2026-10-20 | Injects the host's `gh` token when given no `GITHUB_TOKEN` secret; the driver always passes a fake one | [act](#act) |
| vLLM's CPU image | Image, e2e only | `vllm/vllm-openai-cpu:v0.32.0`, by index digest | vLLM on CPU in the e2e vLLM pod | 2026-10-30 | vLLM 0.32.0's, as above | [vLLM's CPU image](#vllms-cpu-image) |
| `qwen2.5:0.5b` and `Qwen/Qwen2.5-0.5B-Instruct` | Models, e2e only | Ollama manifest digest; Hugging Face commit | The same tiny model on both e2e engines | 2026-10-20 | None recorded | [The e2e models](#the-e2e-models) |
| Docker Compose | Tool, bundled with Docker Desktop | v5.1.0 on the machine of the audit, not pinned | Starts the e2e suite's infrastructure | 2026-10-20 | None for v5.1.0 | [Docker Compose](#docker-compose) |
| The generators: Python, their wheels and models | Dependencies on pods, not installed before step 7 | python-build-standalone 20261201 by SHA-256; each wheel by SHA-256 in `generators/locks/`; each model's files at a pinned revision by SHA-256 | Image, video, music, speech and 3D on a group's pod | 2026-12-08 | None; Python's advisories checked by hand | [Generators on pods](#generators-on-pods) |
| PyPI's JSON API and PyTorch's wheel index | Services | Not versioned | The upload time and SHA-256 of each locked wheel, for the release policy, on every run of a group's pod | 2026-12-08 | PyTorch's index has no attestations | [Generators on pods](#generators-on-pods) |
| GitHub CLI, `gh` | Tool, in the e2e runner image | v2.102.0, by SHA-256 | The `run:` steps of Codeman's workflows in the e2e suite | 2026-10-20 | None for v2.102.0 | [GitHub CLI](#github-cli) |
| Flutter, with Dart | Framework and build tool, for the Mac app only | 3.50.4 stable, commit `fd84ba6`, with Dart 3.14.4; `scripts/build-app.ts` refuses another | The app's window, its tests and its images | 2026-12-30 | None for this version | [The Mac app](#the-mac-app) |
| `material_ui`, with `cupertino_ui` and `intl` | pub.dev, in the Mac app only | 1.14.0, 1.1.8 and 0.20.3, by SHA-256 in `app/pubspec.lock` | Fields, buttons and dialogs that work by keyboard and with a screen reader | 2026-12-30 | None on OSV.dev | [The Mac app](#the-mac-app) |
| Libre Franklin and Material Symbols | Fonts, files in `app/fonts/` | Google's files at a commit, by SHA-256 | The app's text and icons | 2026-12-30 | None recorded | [The Mac app](#the-mac-app) |
| Node.js inside the Mac app | Runtime, in the app | 24.24.0, by SHA-256 for each processor | Runs the core and the broker | 2026-12-30 | None recorded | [The Mac app](#the-mac-app) |

## Audit log

| Date | Scope | Plan | Result |
| --- | --- | --- | --- |
| 2026-09-23 | The page's last general audit: what no later row covers | Not recorded | Not recorded |
| Not recorded | The npm packages, with `npm audit` | Not recorded | No known vulnerabilities |
| 2026-09-24 | OpenCode's advisories | Not recorded | CVE-2026-88624 had no fixed version; accepted for 1.18.32 |
| 2026-10-03 | Self-hosted inference: Runpod, Ollama, Runpod's vLLM worker | [Self-hosted inference](../plans/2026-10-02-self-hosted-inference.md) | No npm package added. Ollama's advisories accepted for 0.35.1 |
| 2026-10-29 | Salad's Container Engine, for `salad-pod` | [Salad pods](../plans/2026-10-29-add-salad-pods.md) | No npm package added: the API is called with `fetch`. The key cannot be scoped, so a dedicated user. Hosts are Community ones; `hosts` must allow them |
| 2026-10-07 | The backend: Cloud Firestore, STS, IAM Credentials, the emulator | [Backend](../plans/2026-10-07-firestore-backend.md) | No npm package added |
| 2026-10-13 | vLLM and its image, Hugging Face | [vLLM on pods](../plans/2026-10-13-vllm-on-pods.md) | vLLM's advisories each list a fix at or before 0.31.0; the rest accepted |
| 2026-10-19 | Running Actions locally: act, `actions/runner`, `github/local-action`, a plain image | [Run GitHub Actions locally](../plans/2026-10-19-run-github-actions-locally.md#audit) | None adopted but the plain image. act 0.2.74, as installed, has CVE-2026-34041 and CVE-2026-34042, fixed in 0.2.86 |
| 2026-10-19 | The agent's jail: ai-jail, bubblewrap, `util-linux` | [Jail the agent](../plans/2026-10-19-jail-the-agent-in-a-read-only-mount-namespace.md#audit) | Nothing added: `unshare`, `mount`, `findmnt` and `setpriv` come from Ubuntu's `util-linux` and `mount`, required packages already on the runner. ai-jail and bubblewrap not adopted |
| 2026-10-20 | `yaml` for the e2e suite | [End-to-end test suite](../plans/2026-10-20-end-to-end-test-suite.md#audit) | 2.9.1 added as a development dependency: ISC, no dependencies, no install scripts, no known vulnerabilities (CVE-2026-33532 fixed in 2.8.3). One maintainer and no provenance attestation, accepted (decision 4). `npm audit`: no vulnerabilities |
| 2026-10-20 | act for the e2e smoke scenarios | [End-to-end test suite](../plans/2026-10-20-end-to-end-test-suite.md#audit) | 0.2.89 adopted for the smoke scenarios only, reversing decision 1 of [Run GitHub Actions locally](../plans/2026-10-19-run-github-actions-locally.md#decisions). CVE-2026-34041 and CVE-2026-34042 fixed in 0.2.86. Without a `GITHUB_TOKEN` secret it injects the host's `gh auth token`: the driver always passes a fake one |
| 2026-10-20 | The e2e engines: vLLM's CPU image, `qwen2.5:0.5b`, `Qwen/Qwen2.5-0.5B-Instruct` | [End-to-end test suite](../plans/2026-10-20-end-to-end-test-suite.md#audit) | `vllm/vllm-openai-cpu:v0.31.0` pinned by index digest, the vLLM version Codeman pins. Both models Apache-2.0, not gated, pinned by manifest digest and by commit |
| 2026-10-20 | The e2e emulator image: Temurin 21 JRE and Firestore's emulator jar | [End-to-end test suite](../plans/2026-10-20-end-to-end-test-suite.md#audit) | `eclipse-temurin:21.0.12_8-jre-noble` by digest, jar v1.22.0 by the SHA-256 firebase-tools 15.34.0 records (decision 3). The emulator's pin changes from the newest in Firebase's cache |
| 2026-10-20 | Docker Compose | [End-to-end test suite](../plans/2026-10-20-end-to-end-test-suite.md#audit) | v5.1.0, bundled with Docker Desktop: Apache-2.0, no advisory for it |
| 2026-10-20 | GitHub CLI for the e2e runner image | [End-to-end test suite](../plans/2026-10-20-end-to-end-test-suite.md#audit) | v2.102.0 (decision 8): MIT, maintained by GitHub, each published advisory fixed at or before it. Linux archives pinned by the SHA-256 of the release's checksums file |
| 2026-10-20 | The e2e suite's Google side: floci-gcp 0.11.0 | [End-to-end test suite](../plans/2026-10-20-end-to-end-test-suite.md#audit) | Not adopted: its STS exchanges only access tokens for GCS downscoping (no Workload Identity Federation, no JWT or JWKS check), its IAM Credentials refuses the `datastore` scope and checks no token, its Firestore is gRPC only, and its Compose file mounts the Docker socket. Pre-1.0, one main maintainer, no release checksums; its AWS sibling had two critical RCEs in September 2026. An in-house fake on Node's built-ins replaces it |
| 2026-10-27 | Codeman's pod images published from `dfef37e`, with the 402 fix | [Answer a spent run with 402](../plans/2026-10-22-answer-a-spent-run-with-402.md#out-of-scope) | Pinned `codeman-ollama@sha256:f5f89da1…` and `codeman-vllm@sha256:061cb8b1…`. Each pulls without credentials, its tag and `org.opencontainers.image.revision` are `dfef37e`, its base layers are the pinned Ollama 0.35.1 or vLLM 0.31.0 image's, and its `/opt/codeman/gateway.js` is byte for byte `dist/gateway.js`. No dependency changed |
| 2026-10-28 | Codeman's pod images published from `8c611a4`, whose gateway reports whether an Ollama model reads images | [Let self-hosted models read images](../plans/2026-10-28-let-self-hosted-models-read-images.md#out-of-scope) | Pinned `codeman-ollama@sha256:98c454e3…` and `codeman-vllm@sha256:a5b4a032…`. Each pulls without credentials, its tag and `org.opencontainers.image.revision` are `8c611a4`, its base layers are the pinned Ollama 0.35.1 or vLLM 0.31.0 image's (4 of 7 and 40 of 43), and its `/opt/codeman/gateway.js` is byte for byte `dist/gateway.js`. No dependency changed |
| 2026-10-29 | Codeman's pod images published from `4c376d5`, whose gateway serves on Salad | [Add Salad pods](../plans/2026-10-29-add-salad-pods.md#handover) | Pinned `codeman-ollama@sha256:80d94429…` and `codeman-vllm@sha256:34759041…`. Each pulls without credentials, its tag and `org.opencontainers.image.revision` are `4c376d5`, its base layers are the pinned Ollama 0.35.1 or vLLM 0.31.0 image's (4 of 7 and 40 of 43), and its `/opt/codeman/gateway.js` is byte for byte `dist/gateway.js`. No dependency changed |
| 2026-10-29 | Codeman's pod images published from `ce1fed1`, whose bundled Runpod adapter tells no room from a failure | [Fall back to the next profile](../plans/2026-10-29-fall-back-to-the-next-profile.md#steps) | Pinned `codeman-ollama@sha256:111bab4d…` and `codeman-vllm@sha256:95e00706…`. Each pulls without credentials, its tag and `org.opencontainers.image.revision` are `ce1fed1`, its base layers are the pinned Ollama 0.35.1 or vLLM 0.31.0 image's (4 of 7 and 40 of 43), and its `/opt/codeman/gateway.js` is byte for byte `dist/gateway.js`. The gateway behaves as before. No dependency changed |
| 2026-10-30 | Ollama 0.40.10's official image, in the catalog for pods started from official images | [Official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md#decisions), decision 1 | `ollama/ollama@sha256:4c5b2787…`, created 2026-10-23, from the verified commit `f52b9e7`; no image signature or revision label. OSV.dev: 9 Go records without a fix in any release up to 0.40.13; each is an exception with its reason, recorded in `docs/web/osv/`. No repository advisory. No CUDA floor. Trivy 0.76.1: 0.35.1's image (`292ee794…`, 488 s) has 144 findings, none high in its OS packages, 50 high in its Go binary, all with a fix (Go 1.26.0, old `golang.org/x` modules); 0.40.10's (512 s) has 33, none high or critical. Replaces 0.35.1 in the catalog; its server variables and serial families are unchanged, its memory estimate and llama.cpp are not. Its upgrade checklist: llama.cpp b11803's fit is b11232's byte for byte, and `/api/ps`, `/api/tags` and `/api/show` keep what the gateway reads, adding `runner`; the batch allowance changed only for decision models. `OLLAMA_VERSION` moved to 0.40.10, with its sources recorded at the tag ([Ollama](#ollama)) |
| 2026-10-30 | vLLM 0.32.0's official image, in the catalog | [Official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md#decisions), decision 1 | `vllm/vllm-openai@sha256:befccf0e…`, created 2026-10-18 from `5df63a7`, the tag's commit (unsigned); no image signature. OSV.dev and GitHub: no advisory; it fixes 0.31.0's 16 records, 2 high. No exception. CUDA 13.0, as 0.31.0's: `VLLM_MIN_CUDA` unchanged. No breaking change to the accepted keys, the parsers or the gateway's arguments. Trivy 0.76.1 (1,377 s): 920 findings without `linux-libc-dev` (3,177 skipped). OS: 15 high, no critical, all with a fix: GnuPG (CVE-2025-68973), Brotli's decoder (CVE-2026-111497), OpenSSL's `PKCS7_verify` and DTLS (CVE-2026-45447, CVE-2026-84782). Python: 3 critical and 5 high, all with a fix: `certifi` and `uv` trust the compromised emSign root (GHSA-6q48-6c7w-9gw2, GHSA-hq85-5cpj-mr62), `msgpack` (2), `setuptools`, `urllib3` (2). No later vLLM release fixes them. Accepted on 2026-10-31 (decision 10), the 22 off the pod's path: GnuPG, since no `gpg` runs in a pod; Brotli's decoder, the OS's `libbrotli1`, which the engines' Go, Python and Rust HTTP clients do not link, and the curl tool that does runs only in the bootstrap; OpenSSL's `PKCS7_verify`, since a pod verifies no PKCS7 or S/MIME; DTLS, since every connection is TLS over TCP; `uv` 0.13.1, a build tool a pod never runs; `setuptools` 80.10.2, which builds packages, and a pod builds none; `msgpack` 1.2.3 (2), which serializes only between vLLM's own processes; `urllib3` 2.8.0 (2), one in proxies, which a pod has none of, one in the chunk parser, which reads only the Hub's answers over verified TLS. This row names 7 of the 8 Python findings, and places some in the wrong copies: the [scan of 2026-11-04](#audit-log) corrects both. Mitigated on 2026-10-31 (decision 10): `certifi`'s, since vLLM downloads the model from Hugging Face over TLS; the gateway starts vLLM on Node.js's roots instead ([the engines' trusted roots](#the-engines-trusted-roots)). Its upgrade checklist: three tool call and three reasoning parsers added, none removed; the auto-fit lines' ends changed, not the start the gateway reads. `VLLM_VERSION` moved to 0.32.0, with its sources recorded at the tag ([vLLM](#vllm-in-codemans-vllm-pod-image)) |
| 2026-10-30 | Node.js 24.22.1 for pods, downloaded by the bootstrap | [Official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md#decisions), decision 9 | linux-x64 tarball pinned by SHA-256 `eb6728e7…`, which matches `SHASUMS256.txt`; its signature verified with release key `5BE8A3F6…` from `nodejs/release-keys`. Replaces 24.21.0, whose root store trusts the compromised `emSign ECC Root CA - G3` |
| 2026-10-30 | Trivy 0.76.1, a maintainer tool for `scripts/scan-image.sh` | [Official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md#decisions), decision 4 | `aquasec/trivy@sha256:790fd66d…`, of 2026-10-21. Apache-2.0, Aqua Security. None of its 5 advisories affects it. The 2026-03 compromise (GHSA-69fq-xp46-6x23) moved tags and pushed malicious images; a digest pin cannot be moved, and the advisory lists such pins as unaffected. Runs in a container with 4 GB, no Docker socket |
| 2026-10-30 | vLLM's CPU image for the e2e suite, moved to the catalog's vLLM | [Official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md#decisions), decision 1 | `vllm/vllm-openai-cpu:v0.32.0@sha256:ffaba398…`, pushed 2026-10-18, 12 days old: the minimum age holds without the bypass. The tag's index and linux/amd64 manifest hash to their recorded digests; no revision label, as `v0.31.0`'s. vLLM 0.32.0's advisories, as above: none. Not scanned with Trivy: it runs only on a developer's machine, in the e2e suite's Compose network ([vLLM's CPU image](#vllms-cpu-image)) |
| 2026-10-30 | Node.js 24.22.1, for the pod images, the local runner image and the e2e images | Not recorded | Node 24.21.0's bundled root store trusts `emSign ECC Root CA - G3`, whose intermediates' keys are compromised ([GHSA-hq85-5cpj-mr62](../web/uv/removal-of-emsign-root-certificate.md)). 24.22.1, the security release of 2026-10-21, removes the root and rejects chains with the intermediates' keys ([v24.22.1](../web/nodejs/node-v24-22-1.md), [blocklist](../web/nodejs/tls-reject-chains-containing-blocked-public-keys.md)): the earliest fix, 9 days old, past a 7-day minimum age. `node:24.22.1-bookworm-slim` pinned by index digest `sha256:be8204d4…` ([the image](../web/docker-hub/node-24-22-1-bookworm-slim.md)). The action's own steps run on the runner's Node, not the images': it bundles 24.22.1 from runner 2.338.1 (24.21.0 at [v2.338.0](../web/github/runner-src-misc-externals-sh-at-197ca02.md), 24.22.1 at [v2.338.2](../web/github/runner-src-misc-externals-sh-at-d1eb12d.md)). The pinned pod images keep Node 24.21.0 until republished from this change |
| 2026-10-31 | The engines' TLS roots: Go's `crypto/x509`, `huggingface_hub` on `httpx2`, `hf_xet`, `requests`, Python's `ssl`, curl | [Official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md#decisions), decision 10 | No dependency added. The gateway writes Node.js's roots to a file and starts both engines with `SSL_CERT_FILE`, `SSL_CERT_DIR`, `REQUESTS_CA_BUNDLE` and `CURL_CA_BUNDLE` on it, over the image's. `SSL_CERT_DIR` is added: Go and OpenSSL otherwise keep `/etc/ssl/certs`, whose store in vLLM's image still trusts the emSign root. Each client honors them but the curl tool, which keeps its default directory and runs only in the bootstrap. Mitigates vLLM 0.32.0's `certifi` finding ([the engines' trusted roots](#the-engines-trusted-roots)) |
| 2026-11-04 | vLLM 0.32.0's official image, scanned again | [Official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md#progress) | `vllm/vllm-openai@sha256:befccf0e…`, Trivy 0.76.1, without `linux-libc-dev`. High and critical with a fix: 27, against 23 on 2026-10-30. OS: the same 15. Python: 3 critical and 9 high. The eighth finding the earlier row lacked is a second `certifi`, 2026.6.17. It, `msgpack` 1.1.2 (2), `setuptools` 70.3.0 and `urllib3` 2.7.0 (2) have no file path in the report and share one layer with 12 other packages, a list that matches what `pip` vendors (inferred from the report; the image's files were not listed). vLLM's own copies are `msgpack` 1.2.3, `setuptools` 80.10.2 and `urllib3` 2.8.0, which have no high or critical finding, and `certifi` 2026.7.22, the mitigated one. These stay accepted, for a better reason than the earlier row's: a pod does not run `pip`. New: `pyasn1` 0.6.4 (CVE-2026-119194 to CVE-2026-119197, published 2026-10-29), each a denial of service while decoding ASN.1, fixed in 0.6.5. Accepted on 2026-11-24, in the row below. No dependency changed |
| 2026-11-06 | Codeman's pod images published from `f00d362`, on Node.js 24.22.1 | [Seed the e2e suite's vLLM model](../plans/2026-11-06-seed-the-e2e-vllm-model-with-refs-main.md#results) | Pinned `codeman-ollama@sha256:1c1771d2…` and `codeman-vllm@sha256:330e23c0…`. Each pulls without credentials, its tag and `org.opencontainers.image.revision` are `f00d362`, its base layers are the pinned Ollama 0.35.1 or vLLM 0.31.0 image's (4 of 7 and 40 of 43), its `/opt/codeman/gateway.js` is byte for byte `dist/gateway.js`, and its `/usr/local/bin/node` is byte for byte the `node` of `node-v24.22.1-linux-x64.tar.xz`, checked against Node.js's `SHASUMS256.txt`. The e2e suite passed all 48 scenarios with this change on GitHub's runner. The pods no longer trust the emSign root. No other dependency changed |
| 2026-11-24 | `pyasn1` 0.6.4 in vLLM 0.32.0's official image | [Official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md#decisions), decision 11 | CVE-2026-119194 to CVE-2026-119197, each a denial of service while decoding ASN.1, fixed in 0.6.5, accepted: a pod's vLLM decodes prompts and the model's files, not ASN.1 from others, and Python's TLS is OpenSSL's. Reviewed with the next vLLM image. No dependency changed |
| 2026-11-24 | OSV.dev's API, which the release policy reads | [Official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md#progress), the audit gap of step 11 | Called with `fetch`: no npm package added. Each request carries a package's name and version, or an advisory's ID, and no key. No rate limit at present; querybatch's pagination is followed. Its documentation is Apache-2.0, in `google/osv.dev`. A failure stops the run unless a passing check of the last 24 hours stands |
| 2026-11-24 | Ollama's registry, for the estimate of an Ollama pod's fit | [Estimate the fit before creating a pod](../plans/2026-11-23-estimate-the-fit-before-creating-a-pod.md), decision 3 | The same registry the pods pull from, called without a token: a manifest and a ranged read of 256 KiB per Ollama pod created. No package added; the GGUF reader is Codeman's own. Its client and the GGUF format recorded at Ollama v0.40.10 in `docs/web/ollama/` ([Ollama's registry](#ollamas-registry)) |
| 2026-11-24 | `undici` 6.28.1 → 6.29.1, in the lockfile only, through `@actions/core` and `@actions/github` | Decision 14 of the plan for official engine images, on `features/multi-service-pods` | `npm audit` found 1 high: 6.28.1 is in the ranges of [GHSA-xjj6-f33q-929c](https://github.com/advisories/GHSA-xjj6-f33q-929c) (high, a server's excess `Content-Encoding` values crash the process), [GHSA-qrxm-fqhp-jwvm](https://github.com/advisories/GHSA-qrxm-fqhp-jwvm) (high, a server's TLS 1.2 renegotiation with another certificate crashes it), [GHSA-2m5v-pch6-74hx](https://github.com/advisories/GHSA-2m5v-pch6-74hx) (high, an `Agent` drops function-valued TLS options such as `checkServerIdentity`), [GHSA-4qv8-2p9j-2685](https://github.com/advisories/GHSA-4qv8-2p9j-2685) and [GHSA-9fm3-97px-rjf6](https://github.com/advisories/GHSA-9fm3-97px-rjf6) (medium, unbounded memory in EventSource and in WebSocket PONGs), all fixed in 6.29.1. The first two reach Codeman only from a malicious or compromised GitHub API endpoint; the last three not at all (no TLS options, EventSource or WebSocket). 6.29.1, published on 2026-10-15, before the advisories (2026-10-23 and 27), is past the 7-day minimum age. From 6.28.1 it adds 6.29.0's retry, diagnostics and test fixes ([release notes](https://github.com/nodejs/undici/releases/tag/v6.29.1)). Same license and maintainers, no dependencies, no install scripts (`prepare` runs only from a git checkout), integrity as the registry gives it. `package.json` is unchanged; `dist/index.js` is rebuilt. `npm audit`: no vulnerabilities |
| 2026-11-25 | The local runner image and the e2e job image, moved to Ubuntu 26.04 | [Review Codeman on Ubuntu 26.04](../plans/2026-11-05-review-codeman-on-ubuntu-26-04.md#steps), step 4 | `ubuntu:resolute-20261105.1@sha256:d66b366d…` ([the image](../web/docker-hub/ubuntu-resolute-20261105-1.md)), Canonical's official image, also `26.04`, `resolute` and `latest`: the newest 26.04 tag, pushed on 2026-11-16, 9 days old, past the 7-day minimum age the [release policy](../security/release-policy.md) sets for images and Node.js. The index and linux/amd64 manifest hash to their recorded digests. Two packages added from Ubuntu's archive, both already on GitHub's `ubuntu-26.04` runner and both in `main`: `sudo-rs` 0.2.13 (Apache-2.0 or MIT; Ubuntu's `/usr/bin/sudo` on 26.04; its `postinst` makes its `sudo` and `su` setuid root and registers the `sudo` alternative; it brings Python 3.14 as a dependency, [the package](../web/ubuntu/usr-lib-cargo-bin-sudo-in-sudo-rs-0-2-13-0ubuntu1-2-amd64-deb.md)) and `bubblewrap` 0.11.1 (LGPL-2+; no maintainer scripts; `bwrap` not setuid; without the fix for CVE-2026-87766, as on the runner, [the package](../web/ubuntu/usr-bin-bwrap-in-bubblewrap-0-11-1-1ubuntu0-3-amd64-deb.md)). No other input changes; the e2e job image's `gh` is unchanged. Not scanned with Trivy, as the noble base was not: it runs only on a developer's machine |
| 2026-12-08 | python-build-standalone 20261201, CPython 3.12.16, for the generators | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 2 | The archive's SHA-256, `9c494efa…`, matches `SHA256SUMS`; SLSA provenance from `release.yml` at the release's commit. MPL-2.0, Astral. 7 days old. No install script. Bundles pip 26.3. See [generators on pods](#generators-on-pods) |
| 2026-12-08 | torch 2.15.0, `+cpu` and `+cu132` | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 2 | Apache-2.0 and other permissive licenses; NVIDIA's proprietary license for the 15 CUDA packages of `cu132`. Owners: 4, `meta-platforms`. Wheels only; no attestation. No advisory. PyPI's Linux wheel is the CUDA 13.2 build |
| 2026-12-08 | `download.pytorch.org`, for torch's CPU build | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 2 | SHA-256 per file; files served from `download-r2.pytorch.org`; no upload time for pip, so `open-key` must read `data-upload-time` for the minimum age |
| 2026-12-08 | diffusers 0.43.0 | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 2 | Apache-2.0, 4 owners, attested, wheel, no advisory. Tree: 51 packages on CPU, 70 with CUDA, all permissive but NVIDIA's. MP4 export needs an encoder outside the approved list |
| 2026-12-08 | transformers 5.24.1, and 4.57.3 for `qwen-tts` | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 2 | Apache-2.0, 6 owners, wheel. 5.24.1: attested, no advisory. 4.57.3: four high advisories fixed only in 5.x: a blocker, resolved by decision 18 (no 4.57.3) |
| 2026-12-08 | accelerate 1.16.0, and 1.12.0 for `qwen-tts` | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 2 | Apache-2.0, 4 owners, wheel, no attestation. 1.16.0: no advisory. 1.12.0: GHSA-4j2p-28q2-5m79, moderate |
| 2026-12-08 | ftfy 6.3.1, approved later that day | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 2 | Apache-2.0, 3 owners, wheel, no advisory. Required by diffusers' Wan image-to-video |
| 2026-12-08 | qwen-tts 0.1.1 | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 2 | Apache-2.0, 1 owner, wheel, no attestation, no advisory. Tree: 88 packages on CPU, 107 with CUDA; its exact pins and `gradio` bring transformers 4.57.3 and Pillow 12.3.0 with high and critical advisories, and LGPL `soxr` and libsndfile. **Blocker**, resolved by decision 18: installed with `--no-deps`; `soxr` and libsndfile approved. **Replaced** by VoxCPM2 on 2026-12-09: it does not run on transformers 5.24.1 |
| 2026-12-08 | TripoSG's code at `fc5c409` | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 2 | `triposg/LICENSE` is Tencent's FlashVDM community license and its transformer is HunyuanDiT-based under Tencent's: not licensed in the EU, the UK or South Korea. **Blocker** for decision 1, resolved by decision 16: TripoSG dropped for TripoSR |
| 2026-12-08 | scikit-image 0.26.0 | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 2 | BSD-3-Clause, 3 owners, attested, wheel, no advisory |
| 2026-12-08 | trimesh 5.2.2 | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 2 | MIT, 1 owner, attested, wheel, no advisory; GLB needs only NumPy |
| 2026-12-08 | BiRefNet at `e2bf8e4`, with `timm` 1.0.31, `kornia` 0.9.2, `torchvision` 0.29.2 | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 2 | MIT, Apache-2.0, Apache-2.0, BSD-3-Clause; wheels, no advisory. The model loads only with `trust_remote_code`, which runs its pinned `birefnet.py` |
| 2026-12-08 | An MP4 (H.264) encoder: PyAV 19.0.2 or imageio-ffmpeg 0.8.2, outside the approved list | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 2 | Both bundle GPL code: `libx264` and `libx265` in PyAV, a GPL-3.0 FFmpeg in imageio-ffmpeg. No advisory. **Blocker** for decision 9's format, resolved by decision 17: imageio-ffmpeg's FFmpeg as a separate process |
| 2026-12-08 | TripoSR's code at `107cefd` and weights at `5b52193`, for decision 16 | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), decision 16 | MIT, weights and code; code not on PyPI, no install script. Tree with Codeman's requirements: 51 packages on CPU, 70 with CUDA, no advisory, all permissive but NVIDIA's. Runs on CPU with transformers 5.24.1 after [its patches](#triposrs-patches) |
| 2026-12-08 | The Qwen3-TTS tree without `qwen-tts`'s pins, for decision 18 | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), decision 18 | transformers 5.24.1, accelerate 1.16.0, without `gradio`: 68 packages on CPU, 87 with CUDA, no advisory. Step 8's test: `qwen-tts` does not import or build on it. **Replaced** by VoxCPM2 on 2026-12-09 |
| 2026-12-08 | The generators' locks and manifest in `generators/` | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 6 | The trees above, with imageio-ffmpeg 0.8.2 in diffusers' and Qwen3-TTS's, and `qwen-tts` itself: 52 / 71, 70 / 89 and 51 / 70 wheels; 109 releases in all. Every SHA-256 matched its index, every release was at least 7 days old on 2026-12-09, and OSV.dev found no advisory. Nine models at their pinned revisions, the e2e suite's tiny ones included |
| 2026-12-09 | `voxcpm` 2.0.3 and VoxCPM2's weights at `7936080`, for decision 18 revised | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), decision 18 | Apache-2.0, weights and code; 1 owner on PyPI, attested from the repository's `publish-to-pypi.yml`; wheel, no install script, no advisory. Its declared tree (169 packages) brings `datasets` 3.6.0 (moderate) and `fsspec` 2025.3.0 (high), and five packages built from source: installed with `--no-deps` on Codeman's list, 62 packages on CPU and 81 with CUDA, no advisory, all permissive but `soxr` and libsndfile (approved) and NVIDIA's. Shares diffusers' environment. `audiovae.pth` is pickled, loaded with `weights_only=True`. See [VoxCPM2](#voxcpm2-decision-18-revised) |
| 2026-12-09 | The generators re-locked for VoxCPM2 | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), decision 18 revised | `voxcpm` and its list joined the `diffusers` lock: 73 / 92 wheels, no version of the previous lock changed; the `qwen-tts` locks and the two Qwen3-TTS models are gone. 105 releases in all: every SHA-256 matched its index, every release was at least 7 days old on 2026-12-09, and OSV.dev found no advisory. VoxCPM2 at `7936080`: six files, not `tokenization_voxcpm2.py` |
| 2026-12-14 | The generators re-locked on torch 2.14.1, `+cpu` and `+cu130`, with torchvision 0.29.1 and torchaudio 2.11.0 | [Generators on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), step 39 (decision 31) | CUDA 13.0's runtime, as vLLM's, since 13.2's crashed under Salad's WSL2. The same 73 / 92 and 51 / 70 wheels: torch, torchvision or torchaudio and the CUDA libraries change version, `nvidia-curand` comes in and `nvidia-cuda-cccl` goes, both under NVIDIA's license; no other version changed. torchvision and torchaudio are pinned: unpinned, pip took PyPI's 0.29.2 and 2.11.1, CUDA 13.2 builds. 105 releases in all: every SHA-256 matched its index, every release was at least 7 days old on 2026-12-14, and OSV.dev found no advisory. Licenses: Apache-2.0, BSD and MIT for torch's three; NVIDIA's for the CUDA libraries, as before. See [how the trees were resolved](#how-the-trees-were-resolved) |
| 2026-12-24 | transformers 5.27.1 in the generators' locks, with `kernels` 0.19.3 and `tomlkit` 0.15.3 | [Upgrade transformers](../plans/2026-12-24-upgrade-transformers-in-the-generators-locks.md#steps), step 3 | [GHSA-p9cj-vqc4-6qf6](../web/osv/transformers-serve-model-pin-bypass-allows-arbitrary-model-loading-and-condition.md) (high, CVE-2026-145808: `transformers serve` ignores its `force_model` pin) affects every release before 5.25.0, so the release policy blocked every group pod with these generators. transformers 5.27.1: Apache-2.0, the same 6 owners, wheel, attested from `huggingface/transformers`'s `release.yml`, no advisory; the latest release, 13 days old. Every release with the fix requires `kernels>=0.19.1,<0.20` and `huggingface-hub>=2.4.0`; the locked `huggingface-hub` 2.5.0, `tokenizers` 0.23.3 and `safetensors` 0.8.0 satisfy it. `kernels` 0.19.3: Apache-2.0, 2 owners, attested from `huggingface/kernels`'s `publish_kernels.yml`, a wheel with a Rust extension whose SBOM lists 267 crates, all permissive but two under MPL-2.0; no install script, no advisory. `tomlkit` 0.15.3, which `kernels` requires: MIT, the `poetry` organization, 1 maintainer listed, a pure-Python wheel, no attestation, no advisory. No other version changed: 75 / 94 and 53 / 72 wheels, 106 releases in all. Codeman's release policy, run on every generator: every SHA-256 matched its index, every release was at least 7 days old on 2026-12-24, and no advisory blocks; it warns of [GHSA-rr9w-vmjp-9cg9](../web/osv/pillow-imagemath-integer-division-and-modulo-can-trigger-a-hardware-exception.md) (moderate, published 2026-12-22) in the locked Pillow 13.0.0, with no fixed release, which the generator server does not reach: it runs no ImageMath. **Finding:** from 5.25.0, `from_pretrained` uses Hub kernels by default; the generator server turns them off ([Hub kernels](#hub-kernels)) |
| 2026-12-30 | The Mac app: `material_ui` 1.14.0 and what it brings, Libre Franklin, Material Symbols | [An app and a CLI](../plans/2026-12-29-operate-codeman-from-an-app-and-a-cli.md), decisions 11 and 20 | BSD-3-Clause for the three packages, by the verified publishers `flutter.dev` and `dart.dev`; no advisory on OSV.dev. OFL-1.1 and Apache-2.0 for the fonts. No install script. Nothing else entered `pubspec.lock` from pub.dev that Flutter's SDK did not already bring |

## Where each dependency runs

```mermaid
flowchart TB
  subgraph Runner["The target repository's GitHub Actions runner"]
    A["Codeman: dist/index.js<br/>with @actions/core, @actions/github"]
    G1["The gateway in the agent job<br/>Serverless only, holds its key"]
    subgraph Sandbox["The sandbox: user codeman-agent, in a read-only jail"]
      O["OpenCode 1.18.32<br/>npm package, integrity checked"]
    end
  end
  subgraph Pod["A pod: on Runpod, Secure Cloud by default; or on Salad"]
    B["The bootstrap, the pod's command"]
    G2["The gateway on port 8080"]
    E["Ollama 0.40.10 or vLLM 0.32.0<br/>on the pod's loopback"]
  end
  A --> GH["GitHub REST and GraphQL"]
  A --> ORK["OpenRouter API: task keys"]
  A --> RP["Runpod REST API v2"]
  A --> SA["SaladCloud API"]
  A --> FS["Firestore, through STS and IAM Credentials"]
  A --> HF1["Hugging Face API: the model check"]
  A --> NPM["npm registry: OpenCode's package"]
  A --> OSV["OSV.dev: the releases' advisories"]
  O --> OR["OpenRouter"]
  O --> G1 --> W["Runpod Serverless: worker-vllm"]
  O -->|"Runpod's proxy or Salad's Container Gateway"| G2 --> E
  E -->|"vLLM downloads the model"| HF2["Hugging Face Hub"]
  B -->|"Node.js, by SHA-256"| NJ["nodejs.org"]
  B -->|"the gateway, by SHA-256"| RAW["raw.githubusercontent.com"]
  B --> G2
```

The diagram shows where each dependency's code runs, and what it reaches. The [sandbox](../glossary.md#sandbox) and the [gateway](../glossary.md#gateway) are described in [agent sandbox](../runs/agent.md#agent-sandbox) and [the gateway](../inference/self-hosted.md#the-gateway).

## npm packages

`package-lock.json` is committed, and every version is exact.

### Runtime

| Package | Version | Purpose | License and maintenance |
| --- | --- | --- | --- |
| `@actions/core` | 3.0.1 | Inputs, logging, failure reporting | Maintained by GitHub, MIT |
| `@actions/github` | 9.1.1 | Authenticated Octokit client with pagination | Maintained by GitHub, MIT |

- **Transitive code:** together they add 26 packages, all from the `@actions` and `@octokit` projects, plus `undici`, `tunnel`, `before-after-hook`, `universal-user-agent`, `content-type` and `json-with-bigint`. None has install scripts.
- **`undici` 6.29.1** (MIT; maintained by the Node.js project, published by `matteo.collina`, `ronag` and `ethan_arrowood`), locked as `^6.23.0` allows: Octokit sends GitHub's API requests through its `fetch`, and `@actions/http-client` uses its `ProxyAgent`. Codeman calls neither directly, nor passes TLS options or uses EventSource or WebSocket.
- **Permissions:** they are bundled into `dist/index.js`, and run with the GitHub App token.

### Development

| Package | Version | Purpose | Notes |
| --- | --- | --- | --- |
| `typescript` | 6.0.3 | Type checking | 7.x is not supported by the lint ecosystem yet. |
| `@types/node` | 24.13.6 | Node.js types | Node 24 is the Actions runtime (`node24`). |
| `esbuild` | 0.28.2 | Bundles `dist/index.js` and the gateway, `dist/gateway.js` | Its install script only verifies the binary; not needed. |
| `@biomejs/biome` | 2.5.14 | Lint and format | One binary, from the one of its 8 platform packages (`@biomejs/cli-*`) that matches the machine; no other transitive dependencies. Chosen over ESLint + typescript-eslint (95 packages). |
| `yaml` | 2.9.1 | Parses the e2e suite's scenario files, the templates and Codeman's workflows, in `e2e/` only | ISC, no dependencies, no install scripts; ships a `yaml` CLI in `node_modules/.bin`. One maintainer (`eemeli`) and no provenance attestation, only registry signatures: accepted ([e2e plan](../plans/2026-10-20-end-to-end-test-suite.md#answered), decision 4). Node has no YAML parser, and `src/yaml.ts` rejects multi-line values on purpose. |

Tests use the built-in `node:test` runner; Node 24 runs TypeScript directly.

### npm settings

`.npmrc` sets:

| Setting | Value | Why |
| --- | --- | --- |
| `ignore-scripts` | `true` | No install scripts run |
| `save-exact` | `true` | Exact versions |
| `engine-strict` | `true` | Installing fails on a Node.js version that `package.json`'s `engines` excludes |

## GitHub Actions

Pinned to full commit SHAs. The e2e workflow, [`.github/workflows/e2e.yml`](../../.github/workflows/e2e.yml), pins the same SHAs as `ci.yml`, which [`e2e/workflow.test.ts`](../../e2e/workflow.test.ts) checks are full commit SHAs.

| Action | Version | Used in |
| --- | --- | --- |
| `actions/checkout` | v7.0.1 | CI, the e2e workflow's suite and pod check, Codeman's `select.yml` and `stage.yml` (the repository in `agent`, and Codeman at its workflow's commit in each job that runs it) |
| `actions/setup-node` | v7.0.0 | CI, the e2e workflow's suite and pod check |
| `actions/create-github-app-token` | v3.2.0 | Codeman's `select.yml` and `stage.yml` |
| `actions/upload-artifact` | v7.0.1 | The e2e workflow's suite, on a failure; Codeman's `select.yml`. Never in the pod check, which uploads nothing |
| `actions/download-artifact` | v8.0.1 | Codeman's `select.yml` (`settle`) and `stage.yml` |

## External services

Codeman calls these APIs with `fetch` or through the packages above. Their documentation is kept in `docs/web/`, with how each page was fetched.

| Service | Used for | Pages |
| --- | --- | --- |
| GitHub REST and GraphQL APIs | Issues, labels, comments, pull requests and reviews, commits through the Git Data API, contents, collaborators' permissions, Actions runs, jobs, logs and artifacts, App installation tokens, and marking a pull request ready | `docs/web/github/` |
| OpenRouter API | [Task keys](../glossary.md#task-key) (list, create, get, disable) and analytics (tokens, requests, throughput, largest prompt); a model's record, without a key, for its [kind](../settings/profiles.md#groups) | `docs/web/openrouter/` |
| npm registry | Downloading the [harness](../glossary.md#harness)'s pinned package and checking its integrity | `docs/web/npm/` |
| OpenCode | The harness's configuration, permissions, providers and `run` command | `docs/web/opencode/` |
| Runpod REST API v2 | Self-hosted inference: pods (create, get, list, terminate), Serverless endpoints (get; and the job queue: run, stream, cancel), GPU prices and availability by cloud, and billing (account, pods) | `docs/web/runpod/` |
| SaladCloud API | Salad pods: container groups (create, get, list, delete) and GPU classes, with their prices | `docs/web/salad/` |
| Ollama | The engine of Ollama pods: pulling a model, its context length, where it loads it, and its OpenAI-compatible API | `docs/web/ollama/` |
| llama.cpp | The server Ollama runs for a model in the pod: how it fits a model to the GPU | `docs/web/llama-cpp/` |
| vLLM | The engine of vLLM pods: its arguments, how it sizes the K/V cache and refuses a context that does not fit, what it reports, tool calling and reasoning parsers | `docs/web/vllm/`, `docs/web/docker-hub/` |
| Hugging Face Hub API | Before creating a vLLM pod: whether its model exists, is public and not gated, has safetensors weights, and how large they are, and its `config.json`, for the estimate of its fit and whether it reads images; its tags and task, for its [kind](../settings/profiles.md#groups); vLLM, in the pod, downloads the model from the Hub | `docs/web/hugging-face/` |
| Ollama's registry | Before creating an Ollama pod: the model's manifest, and its GGUF header by a ranged read, for the estimate of its fit; its config blob, with the GGUF header, for its capabilities and so its [kind](../settings/profiles.md#groups); Ollama, in the pod, pulls the model from it | `docs/web/ollama/` |
| OSV.dev API | The release policy: which advisories affect a pinned release, and each advisory's record | `docs/web/osv/` |
| nodejs.org | The bootstrap, in a pod: Node.js's linux-x64 tarball | `docs/web/nodejs/` |
| PyPI's JSON API and PyTorch's wheel index | `open-key`, for a group's pod: each locked wheel's upload time and SHA-256 (`GET /pypi/<project>/<version>/json`; `download.pytorch.org/whl/<variant>/<project>/`), without a key | `docs/web/pypi/`, `docs/web/pytorch/` |
| raw.githubusercontent.com | The bootstrap, in a pod: `dist/gateway.js` at the action's commit, and, for a group's pod, `generators/manifest.json` and its locks, whose URL names the commit, so the file cannot change ([permanent links](../web/github/getting-permanent-links-to-files.md), "Press Y to permalink to a file in a specific commit"). No GitHub page documents the raw host itself: that it serves a public repository's file without a key or a redirect was seen in the pod checks on Runpod and Salad, and the SHA-256 is what makes the file trusted | `docs/web/github/` |
| Cloud Firestore REST API v1 | The backend: documents read (`batchGet`, `runQuery`), written (`commit`) and in transactions (`beginTransaction`, `rollback`); its emulator, in tests; security rules, quotas and billing | `docs/web/google-cloud/`, `docs/web/firebase/` |
| Google's Security Token Service and IAM Credentials | The backend's access: the job's OIDC token exchanged for a federated token (`token`), then for the service account's (`generateAccessToken`), through Workload Identity Federation | `docs/web/google-cloud/` |
| GitHub Actions' OIDC provider | Each backend job's OIDC token, through `getIDToken` of `@actions/core` | `docs/web/github/` |

## Agent harness: OpenCode

- **What:** the harness that runs the agent in the sandbox, as a child process (`opencode run --format json`). `@opencode-ai/sdk` is not used.
- **Version and pin:** OpenCode v1 1.18.32 (`opencode-ai`), pinned in [`src/harness/opencode.ts`](../../src/harness/opencode.ts) with the npm `dist.integrity` of each platform package (`opencode-linux-x64`, `opencode-linux-arm64`).
  - v2 (`@opencode/cli`, 2.0.x) was not adopted: it is a preview, has no tagged GitHub releases, and the published binaries cannot be traced to a source commit. Re-evaluate it once it becomes the main release.
- **License and maintenance:** MIT; repository [anomalyco/opencode](https://github.com/anomalyco/opencode); very active, with near-daily releases.
- **Transitive code:** the `opencode-ai` npm package runs a `postinstall` script that selects a per-platform package containing one compiled binary (about 185 MB).
  - Codeman skips that package and its script. It downloads the platform package from the npm registry, and checks its integrity before extracting it.
  - There is no npm provenance attestation, only registry signatures.
- **Known vulnerabilities:**
  - CVE-2026-22812 (high): an unauthenticated local HTTP server allowed command execution. Fixed in 1.0.216.
  - CVE-2026-22813 (critical): XSS in the web UI. Fixed in 1.1.10.
  - CVE-2026-88624 (critical): path traversal in the local server's `DELETE /experimental/worktree`, reported for 1.18.26 and earlier. No fixed version existed on 2026-09-24. Accepted for 1.18.32: only the agent can reach that server, and it already runs shell commands in a sandbox with no write token. Upgrade once a fix ships.
- **Permissions:** it runs any shell command as the user that starts it. Its permission system is not a sandbox, and most permissions default to `allow`. It loads configuration and plugins from `opencode.json` and `.opencode/` in the repository.

How Codeman contains it:

1. It runs as the unprivileged `codeman-agent` user, in a jail where only its home and temporary directories are writable (see [agent sandbox](../runs/agent.md#agent-sandbox)).
2. Its configuration goes through `OPENCODE_CONFIG_CONTENT`, which overrides the repository's:
   - `autoupdate: false` and `share: "disabled"`;
   - only one provider: `openrouter`, or on self-hosted inference Codeman's gateway, as `codeman`;
   - on self-hosted inference, the model's context length and, when it reads images, its image input, which OpenCode's catalog cannot give for the gateway's models ([images](../settings/pod-engines.md#images));
   - `deny` for `webfetch`, `websearch`, `question` and `doom_loop`. No permission is left as `ask`, because nobody is there to answer.
   - for `external_directory`, `deny` for every path outside the working tree, then `allow` for `/tmp/*`, `/var/tmp/*` and `/dev/shm/*`, the jail's temporary directories. The last rule that matches wins, and a tool asks for `<directory>/*`, where `*` crosses `/`: the rules cover those directories at any depth, `cd /tmp` included ([shell.ts](../web/opencode/opencode-packages-opencode-src-tool-shell-ts-at-545f51d.md), [external-directory.ts](../web/opencode/opencode-packages-opencode-src-tool-external-directory-ts-at-545f51d.md), [permission/index.ts](../web/opencode/opencode-packages-opencode-src-permission-index-ts-at-545f51d.md), [wildcard.ts](../web/opencode/opencode-packages-core-src-util-wildcard-ts-at-545f51d.md)). The rules do not resolve links, and `bash` checks only the paths of `cd`, `rm`, `cp`, `mv`, `mkdir`, `touch`, `chmod`, `chown` and `cat`: they keep the agent on the checkout, and the jail is the boundary.
3. `opencode.json`, `opencode.jsonc` and `.opencode/` are protected only by the default rules of `.codemanignore` ([change policy](../runs/changes.md#change-policy)), so the apply job drops the agent's changes to them.
   - A repository can re-allow them with `!`. The agent can then change the harness configuration of later runs.
   - Each run's summary warns about the paths no longer protected.

## Self-hosted inference

Audited on 2026-10-03 for the [self-hosted inference plan](../plans/2026-10-02-self-hosted-inference.md). No npm package is added: the Runpod API is called with `fetch`, and the gateway uses only Node's built-in modules.

### Runpod

- **What:** a GPU cloud billed per second, with [pods](../glossary.md#pod) (a container on a GPU, billed while it exists) and Serverless endpoints (workers started on demand, billed while they run).
- **Why:** it serves the GPU for the `runpod-pod` and `runpod-serverless` providers. A small in-house replacement is not possible: it is the hardware.
- **Version and pin:** the REST API v2 (`https://api.runpod.io/v2`). v1, which the plan first named, is deprecated and retired on 2026-11-15 ([migrate from API v1](../web/runpod/migrate-from-api-v1.md)).
- **Data:** the agent's prompts, and so the repository's code, go to a container on Runpod.
  - Codeman creates pods on Secure Cloud, which runs in certified data centers of vetted partners ([data security](../web/runpod/data-security-and-legal-compliance.md)), unless the settings files' `hosts` allow Community Cloud, whose hosts are peer-to-peer providers ([choose a pod](../web/runpod/choose-a-pod.md)).
  - A Serverless endpoint does not report its cloud ([get a Serverless endpoint](../web/runpod/get-a-serverless-endpoint.md)): the maintainer who creates it chooses.
- **Credentials:** API keys are **All**, **Restricted** or **Read Only**. A restricted key can be limited to one Serverless endpoint, but no key expires or has a spending limit ([manage credentials](../web/runpod/manage-credentials.md)). Codeman uses two:
  - an account key, in the jobs that manage pods and read billing, which run no LLM;
  - for Serverless, a key restricted to the endpoint, held by the agent job's gateway, outside the sandbox.
- **Spending:** the account spends prepaid credits. At US$ 0, Runpod stops every pod, and terminates those without a network volume ([billing overview](../web/runpod/billing-overview.md)). An account without auto-pay therefore caps what Codeman can spend there.
- **Terms:** the console's terms apply. Runpod's terms forbid hosts to inspect a pod's data.

### Salad

- **What:** SaladCloud's Container Engine: a container image on a GPU, billed per second while it runs, at a price per GPU class and priority ([billing](../web/salad/salad-container-engine-billing.md)).
- **Why:** it serves the GPU for the `salad-pod` provider, on consumer GPUs that cost less than Runpod's. A small in-house replacement is not possible: it is the hardware.
- **Version and pin:** the public API, `https://api.salad.com/api/public`, with no version in its path ([using the API](../web/salad/using-the-api.md)).
- **Data:** the agent's prompts, and so the repository's code, go to a container on a consumer PC that a third party owns. Salad isolates it in a virtual machine and watches for intrusion, but says its network does not suit sensitive data ([security](../web/salad/security-trust-on-saladcloud.md)). Codeman uses it only when the settings files' `hosts` allow `community` ([hosts](../settings/providers.md#hosts)).
- **Credentials:** one key per user, which reaches every organization and project the user belongs to; no scope, expiry or spending limit ([using the API](../web/salad/using-the-api.md)). Codeman holds it only in the key jobs, which run no LLM. No pod gets it: a pod ends by exiting, since its group's restart policy is `never` ([create container group](../web/salad/create-container-group.md)).
- **Spending:** prepaid credits. At US$ 0, usage is shut down "as soon as possible", and what ran past it is invoiced the next month ([billing](../web/salad/billing.md)). Salad has no billing API, so Codeman's costs are estimates, never reconciled.
- **Rate limit:** 240 requests a minute per key ([using the API](../web/salad/using-the-api.md)).

### Ollama

- **What:** the inference engine of Ollama pods. It pulls a model by name and serves an OpenAI-compatible API ([OpenAI compatibility](../web/ollama/openai-compatibility.md)). It runs llama.cpp's `llama-server` for the model.
- **Why:** it serves the model on pods with `engine: ollama`.
- **Version and pin:** 0.40.10, in the catalog (`ENGINE_RELEASES.ollama`; **In the catalog**, below).
  - The server variables that the [Ollama settings](../settings/ollama.md) give it come from this version's source ([`envconfig/config.go` at v0.40.10](../web/ollama/envconfig-config-go-at-v0-40-10.md)).
  - It runs `llama-server` at the tag it pins, `b11803` ([LLAMA_CPP_VERSION at v0.40.10](../web/ollama/llama-cpp-version-at-v0-40-10.md)).
  - How both fit a model to the GPU was recorded for 0.35.1 and b11232 ([fitting Ollama to the GPU](../plans/2026-10-13-fit-ollama-to-the-gpu.md#context)), and checked again for 0.40.10 (**Upgrade from 0.35.1**, below).
  - 0.35.1, `ollama/ollama` by its index digest `sha256:292ee7945dfc3d5840a181f3ab86fedb1e66703e02c8af98b50f4da56b7e278c`, was in Codeman's own Ollama pod image, which is no longer built ([Codeman's pod images](#codemans-pod-images)). The e2e suite's Ollama pod moved to 0.40.10.
- **License and maintenance:** MIT, [ollama/ollama](https://github.com/ollama/ollama), very active, with releases every few days.
- **Known vulnerabilities** (OSV, 2026-10-03):
  - path traversal: CVE-2024-37032, fixed in 0.1.34; CVE-2026-7020, reported up to 0.20.2;
  - file deletion and archive extraction outside its directory, fixed in 0.1.34 and 0.1.47;
  - out-of-bounds reads in model loading: CVE-2026-7482, fixed in 0.17.1;
  - several denials of service;
  - a token leak to a malicious registry during `pull`: CVE-2025-51471, reported up to 0.9.6;
  - an API without authentication: CVE-2025-63389.

  Accepted for 0.35.1. Its API listens only on the pod's loopback, behind Codeman's gateway, which forwards only the OpenAI-compatible routes. Codeman pulls models only from Ollama's own registry.
- **In the catalog:** 0.40.10, its official image `ollama/ollama:0.40.10` by the index's digest `sha256:4c5b27871a3239a717048f9b93057680a51b60c8119a7016aebb57f938e25e35`, created on 2026-10-23 (`ENGINE_RELEASES.ollama` in [`src/inference/images.ts`](../../src/inference/images.ts), [the image](../web/docker-hub/ollama-ollama-0-40-10.md)).
  - The newest release at least 7 days old. Its binary is built with Go 1.26.10 and newer `golang.org/x` modules, which fix the 50 high findings Trivy reports in 0.35.1's; Trivy finds none in it.
  - Its server variables and the families it serves one request at a time are 0.35.1's. Its scheduler's memory estimate, its runners and llama.cpp (b11803) changed ([v0.40.10](../web/ollama/ollama-v0-40-10.md)); the upgrade checklist below found none of these changes in what Codeman relies on.
- **Upgrade from 0.35.1** (the checklist below, run on 2026-10-30, against the source at both tags):
  - **Server variables:** `envconfig/config.go` is byte for byte the same, so the accepted keys stay.
  - **Families served one request at a time:** the list in `load` is the same, so `OLLAMA_SERIAL_FAMILIES` stays ([server/sched.go at v0.40.10](../web/ollama/server-sched-go-at-v0-40-10.md#parallel-requests)).
  - **The fit:** llama.cpp b11803's `common/fit.cpp` and `common/fit.h` are byte for byte b11232's; the fit's margin (1024 MiB), its least context (4096) and the options Ollama uses (`-c`, `-np`, `-fit`, `-fitt`, `-fitc`) are the same ([common/fit.cpp at b11803](../web/llama-cpp/common-fit-cpp-at-b11803.md), [common/common.h](../web/llama-cpp/common-common-h-at-b11803.md), [common/arg.cpp](../web/llama-cpp/common-arg-cpp-at-b11803.md)). Ollama still passes `-c` as the context times the parallel requests and no `-ngl`, and `MemorySize` still reports `size` equal to `size_vram` only for a model wholly on the GPU ([llm/llama_server.go at v0.40.10](../web/ollama/llm-llama-server-go-at-v0-40-10.md)).
  - **The memory estimate:** the batch's allowance moved to `llm.LlamaServerBatch`, the same for chat models; a decision model batches its whole context and gets 16 slots. The gateway fits the model from `/api/ps`, not from Ollama's estimate, so its fit stays.
  - **Runners and the API:** on Linux, `llama-server` still serves every GGUF model. `/api/ps`, `/api/tags` and `/api/show` add a `runner`; `/api/ps`'s `digest` is the selected manifest's, the same `/api/tags` reports, which the gateway matches; the background upgrade of older models is disabled at the tag ([server/routes.go at v0.40.10](../web/ollama/server-routes-go-at-v0-40-10.md)). The registry still serves `qwen2.5:0.5b` as the manifest of digest `a8b0c515…` when asked for a manifest list.
  - **Code:** `OLLAMA_VERSION`, which the warnings about those families name, moves to 0.40.10. Nothing else changes.
- **Advisories in the catalog** (OSV.dev and GitHub, 2026-10-30): OSV.dev returns 9 Go records for 0.35.1, none with a fix, and the same 9 for every release up to 0.40.13, 0.40.10 included. Their GitHub aliases bound each at or below 0.20.2, but the Go records have no upper bound and no severity. Each is an exception in `ENGINE_RELEASES.ollama.exceptions`, with its reason, and recorded in [`docs/web/osv/`](../web/osv/). GitHub lists no repository advisory for `ollama/ollama`.
- **Permissions:** it runs as root in the pod's container, which holds nothing but the model and the gateway.
- **Upgrade checklist:**
  1. Record the new version's source in `docs/web/ollama/`: `envconfig/config.go` and `server/sched.go` at least. The tests read them at `OLLAMA_VERSION`, and fail until they exist.
  2. Check the [accepted keys](../settings/ollama.md#accepted-keys) against the new version's server variables.
  3. Change `OLLAMA_VERSION` in `src/inference/ollama.ts`, `ENGINE_RELEASES.ollama` in `src/inference/images.ts`, and `Ollama <version>` in the accepted keys' section, together. A test compares them.
  4. Check again how Ollama and `llama-server` fit a model to the GPU, and `OLLAMA_SERIAL_FAMILIES`, which a test compares with the recorded `server/sched.go`.
  5. Record the new image's page in `docs/web/docker-hub/` and its audit in the [audit log](#audit-log).
- **Adding a key:**
  1. Check the key in the source of the Ollama version the catalog pins, recorded in `docs/web/ollama/`.
  2. Add it to `OLLAMA_SETTINGS`, to the [accepted keys](../settings/ollama.md#accepted-keys) table, and to its test, together.

### Ollama's registry

Audited on 2026-11-24 for the [estimate of the fit](../plans/2026-11-23-estimate-the-fit-before-creating-a-pod.md), decision 3.

- **What:** the registry Ollama pulls a model from by name, `registry.ollama.ai`, which speaks the Docker registry's v2 API ([the tool](../web/tools/ollama.md), [server/images.go](../web/ollama/server-images-go-at-v0-40-10.md)). It is not a new host: each Ollama pod already pulls its model from it.
- **What Codeman calls,** in the [key job](../glossary.md#key-jobs), with `fetch`, before creating an Ollama pod on an image that fits the model to the GPU ([`ollama-registry.ts`](../../src/inference/ollama-registry.ts)):
  1. `GET https://registry.ollama.ai/v2/<namespace>/<model>/manifests/<tag>`, accepting a plain manifest only: the sizes of its model and projector layers.
  2. `GET https://registry.ollama.ai/v2/<namespace>/<model>/blobs/<digest>` of the model layer, with `Range: bytes=0-262143`: the GGUF header's metadata, read as Ollama reads it ([fs/gguf/gguf.go](../web/ollama/fs-gguf-gguf-go-at-v0-40-10.md)). Ollama downloads blobs in ranged parts too ([server/download.go](../web/ollama/server-download-go-at-v0-40-10.md)); on 2026-11-24 the registry redirected the blob to its storage, which answered `206 Partial Content`.
- **Why:** a model whose K/V cache cannot fit the GPU stops the run before a pod is paid for. A small in-house reader is what Codeman does: no package is added, and the GGUF reader keeps only numbers, strings and short arrays of numbers.
- **License and maintenance:** the registry is Ollama's service; its client and the GGUF format are in [ollama/ollama](https://github.com/ollama/ollama), MIT, at the tag Codeman pins (v0.40.10).
- **Failures:** a model on another registry, a manifest list, a layer that is not GGUF, a header beyond 256 KiB, an error or a timeout give no estimate, and the pod is created as before: the gateway's fit still decides.
- **Permissions:** public, unauthenticated and read-only.
- **Data:** the requests carry only the model's name and its layer's digest.
- **Credentials:** none.
- **Spending:** free. Two requests per Ollama pod Codeman creates, and 256 KiB of the model's file, against the whole file the pod pulls.
- **Terms:** each model has its own license, in its manifest's license layer, which the person who chooses it is responsible for.

<a id="vllm-in-codemans-vllm-pod-image"></a>

### vLLM

Audited on 2026-10-13 for the [plan for vLLM on pods](../plans/2026-10-13-vllm-on-pods.md).

- **What:** an inference engine that serves Hugging Face models with an OpenAI-compatible API. It refuses to start rather than move a model or its cache off the GPU ([kv_cache_utils.py](../web/vllm/vllm-v1-core-kv-cache-utils-py-at-v0-32-0.md)).
- **Why:** it batches concurrent requests whatever the model, which Ollama does not for some families ([Ollama settings](../settings/ollama.md#parallel-requests)). A small in-house replacement is not possible.
- **Version and pin:** 0.32.0, in the catalog (`ENGINE_RELEASES.vllm`; **In the catalog**, below).
  - Its CUDA needs hosts whose driver supports CUDA 13.0, which Codeman requires when it creates a vLLM pod (`VLLM_MIN_CUDA`).
  - The [vLLM settings](../settings/vllm.md) and the parsers come from this version's source.
  - 0.31.0, `vllm/vllm-openai:v0.31.0` by its index digest `sha256:c1c9f6fd5c109ba7f0546a59f5b2f15fb87f64c77782e90a27b648b42a8e67c3`, 9.04 GB compressed for linux/amd64 ([the image](../web/docker-hub/vllm-vllm-openai-v0-31-0.md)), was in Codeman's own vLLM pod image, which is no longer built ([Codeman's pod images](#codemans-pod-images)).
- **In the catalog:** 0.32.0, its official image `vllm/vllm-openai:v0.32.0` by the index's digest `sha256:befccf0e7e4089aa23926bb6f887a85c0d46c2a99e6de5c5ffdf5cb7957c5b34`, created on 2026-10-18 ([the image](../web/docker-hub/vllm-vllm-openai-v0-32-0.md), `ENGINE_RELEASES.vllm`).
  - It fixes 0.31.0's 16 OSV.dev records, 2 of them high (GHSA-6757-hggm-hp2w, GHSA-h3rc-j82p-2c3h), and has none of its own on 2026-10-30.
  - CUDA 13.0, as 0.31.0's, so `VLLM_MIN_CUDA` does not change.
  - Trivy finds 27 high and critical findings with a fix in its OS and Python packages, as of 2026-11-04 ([audit log](#audit-log)). 22 are accepted: they are in packages a pod does not run. 4, in `pyasn1` 0.6.4, were accepted on 2026-11-24: a pod's vLLM decodes prompts and the model's files, not ASN.1 from others, and Python's TLS is OpenSSL's. They are reviewed with the next vLLM image. The last, `certifi`'s trust in the compromised emSign root, is mitigated: the gateway starts vLLM on Node.js's roots instead ([the engines' trusted roots](#the-engines-trusted-roots)).
  - Its breaking changes leave the accepted keys, the parsers (it only adds some) and the gateway's arguments and `/metrics` labels as they are ([v0.32.0](../web/vllm/v0-32-0.md#breaking-changes-that-touch-codemans-use)).
- **Upgrade from 0.31.0** (the checklist below, run on 2026-10-30, against the source at both tags):
  - **Accepted keys:** every argument behind them, its type and its default are 0.31.0's; `kv-cache-dtype`'s values are all still accepted ([arg_utils.py at v0.32.0](../web/vllm/vllm-engine-arg-utils-py-at-v0-32-0.md), [cache.py](../web/vllm/vllm-config-cache-py-at-v0-32-0.md)). The speculative methods are the same ([speculative.py](../web/vllm/vllm-config-speculative-py-at-v0-32-0.md)).
  - **Refused keys:** the server's `host`, `port`, `uds`, `api-key`, `allowed-origins`, `root-path` and `middleware` are still there, and `allowed-origins` now defaults to none. The new `--grpc-port`, which opens a gRPC listener only with `VLLM_USE_RUST_FRONTEND=1`, is not accepted, like any key not listed ([cli_args.py](../web/vllm/vllm-entrypoints-launchers-cli-args-py-at-v0-32-0.md)).
  - **Parsers:** `hf`, `plamo3` and `qwen3_json` join the tool call parsers, and `hf`, `minicpmv` and `plamo3` the reasoning parsers; none goes. `VLLM_TOOL_PARSERS` and `VLLM_REASONING_PARSERS` take them. A parser that does not suit the model may now fail vLLM's start, before the gateway's probe.
  - **CUDA:** 13.0, as 0.31.0's; `VLLM_MIN_CUDA` stays.
  - **What the gateway reads:** the auto-fit lines keep their start, which the gateway matches, and change their end ("fits in available KV cache memory (X GiB GPU)"); the tests' fixtures follow ([kv_cache_utils.py](../web/vllm/vllm-v1-core-kv-cache-utils-py-at-v0-32-0.md)). `vllm:cache_config_info` and the scheduler's gauges are the same; a new counter of refused admissions has no `engine` label ([loggers.py](../web/vllm/vllm-v1-metrics-loggers-py-at-v0-32-0.md)). The usage variables are the same ([envs.py](../web/vllm/vllm-envs-py-at-v0-32-0.md)).
  - **The probe:** `max_tokens` is now an upper bound, not reserved from the context; the gateway's cap of half the context stays.
  - **MIG:** the release notes name no fix for a MIG UUID in `CUDA_VISIBLE_DEVICES`, so the gateway still gives the GPU by index.
- **License and maintenance:** Apache-2.0, [vllm-project/vllm](https://github.com/vllm-project/vllm), very active: a release about every two weeks ([v0.31.0](../web/vllm/v0-31-0.md), [v0.32.0](../web/vllm/v0-32-0.md)).
- **Transitive code:** the image holds PyTorch, CUDA's libraries, FlashInfer, Transformers, XGrammar and their Python dependencies, all from vLLM's build ([v0.32.0](../web/vllm/v0-32-0.md#images-and-cuda)). Codeman adds nothing to the image: the bootstrap downloads Node's binary and the gateway into the pod.
- **Known vulnerabilities** (GitHub's advisories for vllm-project/vllm, 2026-10-13): over 100 published.
  - Most are denials of service from crafted requests, many through multimodal inputs.
  - Some are remote code execution through a model's or a request's code (`trust_remote_code`, `mm_processor_kwargs`).
  - Each lists a fix at or before 0.31.0, which itself fixes several high ones.

  Accepted for 0.31.0. vLLM listens only on the pod's loopback, behind Codeman's gateway, which forwards only the OpenAI-compatible routes, and only for the runs' tokens. `trust-remote-code`, plugins and chat templates are refused ([vLLM settings](../settings/vllm.md#refused-keys)).
- **Permissions:** it runs as root in the pod's container, which holds nothing but the model, vLLM's caches and the gateway.
- **Data:**
  - It sends anonymous usage statistics to `https://stats.vllm.ai` by default. The gateway sets `VLLM_NO_USAGE_STATS=1` and `DO_NOT_TRACK=1` ([envs.py](../web/vllm/vllm-envs-py-at-v0-32-0.md)).
  - Arguments that send the cache, events, traces or requests elsewhere are refused.
  - It downloads the model from Hugging Face.
- **Upgrade checklist:**
  1. Record the new version's pages in `docs/web/vllm/`, and its image's page in `docs/web/docker-hub/`. The tests read them at `VLLM_VERSION`.
  2. Change `VLLM_VERSION` in `src/inference/vllm.ts` and `ENGINE_RELEASES.vllm` in `src/inference/images.ts` together. A test compares them, and checks the digest against the image's recorded page.
  3. Check against the new pages: the accepted keys, the refused ones, the parsers, the CUDA floor (`VLLM_MIN_CUDA`, which a test compares with the image's CUDA), and the messages the gateway reads (auto-fit, `/metrics`).
  4. Change `vLLM <version>` in the [accepted keys](../settings/vllm.md#accepted-keys)' section. A test compares it.
  5. Record the new image's audit in the [audit log](#audit-log), and move the e2e suite's [CPU image](#vllms-cpu-image) to the same version.
- **Adding a key:**
  1. Check the key in the source of the vLLM version the catalog pins, recorded in `docs/web/vllm/`.
  2. Add it to `VLLM_SETTINGS`, to the [accepted keys](../settings/vllm.md#accepted-keys) table, and to its test, together.

### Hugging Face

Audited on 2026-10-13 for the [plan for vLLM on pods](../plans/2026-10-13-vllm-on-pods.md), decision 10.

- **What:** the Hub where vLLM's models are published, by ID (`namespace/name`).
  - Codeman's [key job](../glossary.md#key-jobs) calls one route of its API, `GET https://huggingface.co/api/models/<id>?blobs=true`, with `fetch` ([hf_api.py](../web/hugging-face/src-huggingface-hub-hf-api-py-at-v2-2-0.md)), and reads the model's `config.json` at `main`, `GET https://huggingface.co/<id>/resolve/main/config.json`: for the [estimate of its fit](../settings/vllm.md#the-fit-estimated), and whether vLLM serves a vision tower.
  - vLLM, in the pod, downloads the model's files from the Hub.
- **Why:** before paying for a pod, a model that does not exist, is private or gated, or has no safetensors weights stops the run. The weights' size sets the pod's container disk.
  - A small in-house check is what Codeman does: no client library is added. `huggingface_hub` is Python, and the call is one request.
- **License and maintenance:** the Hub is Hugging Face's service. Its route is described by its official client, [huggingface/huggingface_hub](https://github.com/huggingface/huggingface_hub) (Apache-2.0, v2.2.0 of 2026-10-08), since its OpenAPI document leaves it out ([tool](../web/tools/hugging-face.md)).
  - A change to the route's response would show as a refused model, with the Hub's answer in the message.
- **Permissions:** the calls are public, unauthenticated and read-only.
- **Data:** the request carries only the model's ID.
- **Credentials:** none. Codeman holds no Hugging Face token: gated and private models are out of scope.
- **Spending:** free. Codeman makes one call per vLLM pod it creates. Anonymous calls count against the Hub's limits per IP address ([rate limits](../web/hugging-face/hub-rate-limits.md)):
  - its API limit, 500 per 5 minutes;
  - its resolver limit, for downloads, 3,000 per 5 minutes.
- **Terms:** Hugging Face's terms of service apply to the Hub. Each model has its own license, which the person who chooses it is responsible for.

### Runpod's vLLM worker

- **What:** Runpod's official Serverless worker, [runpod-workers/worker-vllm](https://github.com/runpod-workers/worker-vllm), running vLLM.
  - Codeman sends it OpenAI-compatible requests as jobs, `{"openai_route": ..., "openai_input": ...}`: the shape Runpod's own OpenAI-compatible route sends ([`src/handler.py`](https://github.com/runpod-workers/worker-vllm/blob/v2.28.0/src/handler.py) at v2.28.0).
  - A streamed request's output is vLLM's own events.
- **Version and pin:** a maintainer chooses it, pinned to a release image (`runpod/worker-v1-vllm:<version>`), when creating the endpoint in Runpod's console. Codeman never runs it and does not install it: it checks the endpoint's settings when a run opens.
- **License and maintenance:** MIT, maintained by Runpod, released weekly (v2.28.0 on 2026-09-28).

### Codeman's pod images

- **What:** one image per [engine](../glossary.md#engine), which pods ran before they started from the engines' official images: Ollama's image or vLLM's, each with Node's binary (from `node:24.22.1-bookworm-slim` in the last ones, `node:24.21.0-bookworm-slim` before) and the gateway, `dist/gateway.js`.
- **Status:** retired by the [plan to start pods from official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md) (decision 5). Their Dockerfile and the workflow that published them are gone: nothing builds them.
- **What stays:** the images published to GitHub's container registry, `ghcr.io/<owner>/codeman-ollama` and `ghcr.io/<owner>/codeman-vllm`, untouched, since pods created from them may still run. The last pinned were published from `f00d362`, on Node.js 24.22.1 ([audit log](#audit-log)). The lists of older images in `src/inference/` still tell them apart ([keep older images listed](guide.md#keep-older-images-listed)).

### Node.js for pods

Audited on 2026-10-30 for the [plan to start pods from official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md), decision 9.

- **What:** Node.js's official linux-x64 binary, which the bootstrap downloads into a pod started from an engine's official image, to run the gateway.
- **Version and pin:** 24.22.1, published on 2026-10-21 ([v24.22.1](../web/nodejs/node-v24-22-1.md)), as `NODE_RELEASE` in [`src/inference/images.ts`](../../src/inference/images.ts): `https://nodejs.org/dist/v24.22.1/node-v24.22.1-linux-x64.tar.gz`, SHA-256 `eb6728e77c576a35162c122c45ccadf224d89ff00abc8dae46cc2897c6002d7c`. It replaces 24.21.0, which Codeman's retired pod images bundled until those published from `f00d362`.
- **Why this release:** 24.21.0's root store trusts `emSign ECC Root CA - G3`, under which eight intermediates had their keys compromised (GHSA-hq85-5cpj-mr62). 24.22.1, the earliest fix, removes that root and blocks the eight intermediates' keys ([security releases](../web/nodejs/wednesday-october-21-2026-security-releases.md)). The gateway calls `api.runpod.io` with the Runpod key over TLS.
- **How the digest was checked:**
  1. The tarball was downloaded from `nodejs.org`, which served it without a redirect; its SHA-256 matches its line in `SHASUMS256.txt`.
  2. `SHASUMS256.txt.sig` is an Ed25519 signature by `5BE8A3F6C8A5C01D106C0AD820B1A390B168D356` (Antoine du Hamel), a release key in the README at `v24.22.1` and in `nodejs/release-keys` at `481637f`. It was verified with Node's `crypto`, from the key in that repository: GnuPG was not on the machine. A tampered copy failed. The key's expiry and revocation were not checked.
- **Known vulnerabilities:** OSV.dev covers no Node.js release, so its security releases are the source. 24.22.1 is the security release of 2026-10-21; the next 24.x release, 24.22.2, has V8 backports and a stream fix only ([v24.22.1](../web/nodejs/node-v24-22-1.md)).
- **The engines' roots:** the engines trust its roots too ([below](#the-engines-trusted-roots)).

To pin a new Node.js release:

1. **Read its security release** on `nodejs.org`, and save its page in `docs/web/nodejs/`: OSV.dev has no records of Node.js.
2. **Check its tarball:** its SHA-256 against `SHASUMS256.txt`, and that file's signature with a key of `nodejs/release-keys`, as above.
3. **Change `NODE_RELEASE`:** `url`, `sha256`, `release.version`, `publishedAt`, `replaces` and `provenance`.
4. **Under the minimum age of 7 days,** it passes only with `release.urgentFix`, the maintainer's written reason it cannot wait ([Node.js's urgent fix](../security/release-policy.md#nodejss-urgent-fix)). Remove the field once the release is 7 days old: the release policy notes when it can go.
5. **Record the audit** in the [audit log](#audit-log), then follow [pin a new engine version](../security/release-policy.md#pin-a-new-engine-version) from its step 7.

### The engines' trusted roots

Checked on 2026-10-31 for the [plan to start pods from official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md#decisions), decision 10.

- **Why:** vLLM 0.32.0's image trusts the compromised `emSign ECC Root CA - G3` twice: in `certifi` 2026.7.22 (GHSA-6q48-6c7w-9gw2) and in its system store, `ca-certificates` (seen in the CPU image, 20260601~22.04.1). Ollama 0.40.10's system store (20260816ubuntu0.24.04.1) no longer has it.
- **What the gateway does:** before it starts either engine, it writes Node.js's own roots (`tls.rootCertificates`, 118 on 24.22.1) to `/tmp/codeman/roots/roots.pem`, alone in its directory, and starts the engine with four variables pointing at it ([`roots.ts`](../../src/gateway/roots.ts)):

  | Variable | Value | Read by |
  | --- | --- | --- |
  | `SSL_CERT_FILE` | The file | Go, OpenSSL's defaults, `httpx2`, `hf_xet` |
  | `SSL_CERT_DIR` | Its directory | Go and OpenSSL, which otherwise add every root of `/etc/ssl/certs` to the file's |
  | `REQUESTS_CA_BUNDLE` | The file | `requests` |
  | `CURL_CA_BUNDLE` | The file | `requests`, the curl tool |

- **Over the image's values:** the four replace any value the image sets, and the gateway logs what they replace. The engines then trust exactly what the gateway trusts, whatever image `pod-image` names. A pod reaches only public hosts, so no image needs a private CA.
- **What each consumer honors**, read in the source at the versions in the images, and checked in the CPU images against `huggingface.co`, the Xet storage and `registry.ollama.ai`: refused with a store that lacks their roots, served with Node.js 24.22.1's. The GPU image's layers hold the same `huggingface_hub`, `hf_xet`, `requests`, `certifi` and `truststore` as the CPU image's.

  | Consumer | Version | Reads | Source |
  | --- | --- | --- | --- |
  | Ollama, Go's `crypto/x509` | Go 1.26.10 | `SSL_CERT_FILE` and `SSL_CERT_DIR`. With the file alone, it still trusts `/etc/ssl/certs` | [root_unix.go](../web/go/go-src-crypto-x509-root-unix-go-at-4e8c85f.md), [root_linux.go](../web/go/go-src-crypto-x509-root-linux-go-at-4e8c85f.md) |
  | `huggingface_hub`, which downloads the model | 2.2.0, on `httpx2` 2.13.1, not `requests` or `httpx` | `SSL_CERT_FILE` alone; without it, the system's store through `truststore`, never `certifi` | [_http.py](../web/hugging-face/src-huggingface-hub-utils-http-py-at-v2-2-0.md#the-http-client), [_config.py](../web/httpx2/httpx2-src-httpx2-httpx2-config-py-at-d91c9f4.md), [_ssl.py](../web/httpx2/httpx2-src-httpcore2-httpcore2-ssl-py-at-d91c9f4.md) |
  | `hf_xet`, for files stored with Xet | 1.7.0: `reqwest` 0.13.2, rustls, `rustls-native-certs` 0.8.3 | `SSL_CERT_FILE` and `SSL_CERT_DIR`, either replacing the system's store | [Cargo.lock](../web/xet-core/xet-core-hf-xet-cargo-lock-at-4b48571.md), [others.rs](../web/rustls/rustls-platform-verifier-rustls-platform-verifier-src-verification-others-rs-at.md), [lib.rs](../web/rustls/rustls-native-certs-src-lib-rs-at-71e4dd8.md) |
  | `requests` | 2.34.2 | `REQUESTS_CA_BUNDLE`, then `CURL_CA_BUNDLE`; `certifi` otherwise. It ignores `SSL_CERT_FILE` | [sessions.py](../web/requests/requests-src-requests-sessions-py-at-6e83187.md), [certs.py](../web/requests/requests-src-requests-certs-py-at-6e83187.md) |
  | Python's `ssl` defaults, as `aiohttp` and `urllib` use them | Python 3.12.15, OpenSSL 3.5.9 | `SSL_CERT_FILE` and `SSL_CERT_DIR`, through OpenSSL; with both set, only the file's 118 roots | [ssl.rst](../web/cpython/cpython-doc-library-ssl-rst-at-e848e4b.md), [OpenSSL](../web/openssl/openssl-doc-man3-ssl-ctx-load-verify-locations-pod-at-45e844f.md) |
  | The curl tool | 7.81.0 in the CPU image | `CURL_CA_BUNDLE` as its file, but it keeps its default directory, `/etc/ssl/certs`; `SSL_CERT_DIR` is read only without `CURL_CA_BUNDLE` | [cacert.d](../web/curl/curl-docs-cmdline-opts-cacert-d-at-7161cb1.md), [capath.d](../web/curl/curl-docs-cmdline-opts-capath-d-at-7161cb1.md) |

- **What still trusts the image's roots:**
  - The curl tool, through `/etc/ssl/certs`. Neither engine runs it; the bootstrap does, before the gateway, for Node.js's tarball, which it checks by SHA-256.
  - Code that loads `certifi`'s bundle itself, found in the CPU image: pip, `sentry_sdk`'s transport and matplotlib's reading of URLs. None runs in a pod. `httpx` 0.28.1, also there, loads it only without `SSL_CERT_FILE`.
- **Tests:** [`roots.test.ts`](../../src/gateway/roots.test.ts) checks that the file holds exactly `tls.rootCertificates`, alone in its directory, that both engines' environments get the four variables over the image's, and, on Node.js 24.22.1 or later, that `emSign ECC Root CA - G3` is absent.

### OSV.dev

Audited on 2026-11-24, from its pages in `docs/web/osv/`, for the [plan to start pods from official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md#progress).

- **What:** an open database of vulnerabilities, which the [release policy](../security/release-policy.md) reads on every run on a pod.
- **Why:** it catches an advisory published after a release was pinned. A small in-house replacement is not possible: it is the data.
- **Version and pin:** API v1, `https://api.osv.dev`, called with `fetch`, so no package is added ([API](../web/osv/api.md)).
- **Coverage:** Codeman asks it about the engines' Go module and PyPI package. It covers no Node.js release, and Codeman does not ask it about an image's OS packages.
- **Data:** each request carries only a package's name and version, or an advisory's ID.
- **Credentials:** none.
- **Spending:** free, with no rate limit at present ([API](../web/osv/api.md#is-the-api-rate-limited)).
- **Limits:** a response over HTTP/1.1 is cut at 32 MiB ([API](../web/osv/api.md#are-there-any-response-size-limits)); a batch's answer pages past 1,000 advisories for one query or 3,000 in all, and [`osv.ts`](../../src/inference/osv.ts) follows each `next_page_token` ([querybatch](../web/osv/post-v1-querybatch.md#pagination)). Codeman's batches hold a few queries, an engine's release and the one it replaces, far below either.
- **Maintenance and license:** the service and its documentation are developed in [google/osv.dev](https://github.com/google/osv.dev), Apache-2.0 ([OSV.dev's pages](../web/tools/osv-dev.md)). Its records come from the databases that publish them, such as GitHub's, PyPI's and Go's, under their own terms.
- **When it fails:** a passing check of the last 24 hours stands; otherwise the run stops ([when OSV.dev does not answer](../security/release-policy.md#when-osvdev-does-not-answer)).

### Trivy

Audited on 2026-10-30 for the [plan to start pods from official engine images](../plans/2026-10-30-start-pods-from-official-engine-images.md), decision 4.

- **What:** Aqua Security's vulnerability scanner. [`scripts/scan-image.sh`](../../scripts/scan-image.sh) runs it against an image by digest, when a maintainer pins one, and the result goes in the [audit log](#audit-log).
- **Why:** an engine's image holds OS and Python packages that the engine's own advisories do not cover ([E5](../plans/2026-10-30-investigate-multi-service-pods.md#e5-scanning-os-packages)). Writing a scanner is not small: it needs vulnerability databases. Grype, the alternative, ran out of memory on vLLM's image.
- **Version and pin:** 0.76.1, of 2026-10-21, its official image `aquasec/trivy` by the index's digest `sha256:790fd66d1697395d8693d1acaa1ea702406a20f109b6fc7bac8db623eca6c06c` ([the image](../web/docker-hub/aquasec-trivy-0-76-1.md)). It is built with Go 1.27.3, which distrusts the compromised eMudhra (emSign) intermediates. The image has two Sigstore bundles as referrers, not verified.
- **License and maintenance:** Apache-2.0, [aquasecurity/trivy](https://github.com/aquasecurity/trivy), maintained by Aqua Security, with a release every few weeks; its GitHub releases are immutable (`immutable: true`).
- **Known vulnerabilities** (`GET /repos/aquasecurity/trivy/security-advisories`, 2026-10-30): five, none affecting 0.76.1.
  - [GHSA-69fq-xp46-6x23](../web/trivy/trivy-ecosystem-supply-chain-temporarily-compromised.md) (critical): the 2026-03 supply-chain compromise. With stolen credentials, an attacker published a malicious v0.69.4, moved the tags of `trivy-action` and `setup-trivy`, and pushed malicious v0.69.5 and v0.69.6 images. A digest names the image's exact bytes, so a pin by digest cannot be moved to other ones; the advisory lists images referenced by digest as unaffected. OSV.dev's Go record, GO-2026-4919, has no upper bound, while GitHub's names only 0.69.4.
  - [GHSA-mcj4-mphf-j9ff](../web/trivy/path-traversal-via-a-crafted-vulnerability-database-or-other-downloaded-artifact.md) (high): path traversal through a crafted database, fixed in 0.71.1.
  - Three moderate ones, fixed in 0.51.2, 0.71.0 and 0.72.0.
- **Permissions:** it runs as root in its container, limited to 4 GB of memory, with its database, temporary and report directories mounted; no Docker socket. It reads the image from its registry anonymously, and its databases from `mirror.gcr.io`.

### Generators on pods

Audited on 2026-12-08 for step 2 of the [plan to generate images, video, audio and 3D on pods](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), decisions 1 and 2. Step 6 pinned them in `generators/` ([re-lock the generators](#re-lock-the-generators)); pods install them from step 7 on.

> [!NOTE]
> Three findings contradicted decisions 1 and 2, and the maintainer answered them on 2026-12-08 (decisions 16 to 18): [TripoSG's code](#finding-triposgs-model-code-is-under-tencents-licenses) is under Tencent's licenses, so 3D uses TripoSR; [MP4 with H.264](#finding-h264-needs-a-gpl-encoder) needs a GPL encoder, run as a separate program; and [`qwen-tts`'s pins](#finding-qwen-tts-pins-releases-with-high-advisories) carry high advisories, so it was to be installed without them. It does not run that way, so speech uses [VoxCPM2](#voxcpm2-decision-18-revised) since 2026-12-09.

#### How the trees were resolved

1. In `python:3.12-slim` for `linux/amd64` (CPython 3.12.16, the version [python-build-standalone 20261201](../web/python-build-standalone/python-build-standalone-20261201.md) ships), with pip 26.3, the version that build bundles.
2. Each family with `pip install --dry-run --report --ignore-installed --only-binary=:all:` and `torch==2.14.1` (`torch==2.15.0` until 2026-12-14), against PyPI with `--uploaded-prior-to 2026-12-01T00:00:00Z`: the release policy's minimum age of 7 days.
3. Then once per variant against PyTorch's index (`--index-url https://download.pytorch.org/whl/<cpu|cu130>` with PyPI as the extra index), with `torch==2.14.1+<variant>` and the versions of step 2 as constraints. pip refuses `--uploaded-prior-to` there: the index gives pip no upload time (it has `data-upload-time` in its HTML, which pip does not read).
4. Each version checked on OSV.dev with `POST /v1/querybatch`, and each direct dependency's owners and provenance on PyPI's JSON and Integrity APIs.
5. The TripoSR tree and the Qwen3-TTS tree without `qwen-tts`'s pins were resolved later that day the same way, with `cuda-bindings` and `nvidia-nvjitlink` constrained to the versions of step 3.
6. `voxcpm`'s declared tree and Codeman's list for it were resolved the same way on 2026-12-09, the declared one with `--prefer-binary`, since five of its packages have no wheel.
7. The diffusers and TripoSR families were resolved again on 2026-12-14 with `torch==2.14.1`, for the variants `cpu` and `cu130` instead of `cu132` ([step 39 of the plan](../plans/2026-12-08-generate-images-video-audio-and-3d-on-pods.md#steps), decision 31): CUDA 13.0's runtime, as vLLM's image. Same requirements, but `torchvision==0.29.1` and `torchaudio==2.11.0`, the releases PyTorch built for `cu130` ([torchvision 0.29.1](../web/pypi/torchvision-0-29-1.md), [torchaudio 2.11.0](../web/pypi/torchaudio-2-11-0.md)): unpinned, pip takes 0.29.2 and 2.11.1 from PyPI, which are CUDA 13.2 builds, torchvision's with its own CUDA 13.2 runtime. The package counts did not change.
8. The diffusers and TripoSR families were resolved again on 2026-12-24 with `transformers==5.27.1` ([Upgrade transformers](../plans/2026-12-24-upgrade-transformers-in-the-generators-locks.md#steps)), against PyPI with `--uploaded-prior-to 2026-12-17T00:00:00Z`, and with the committed locks' versions as constraints, but for the packages the requirements pin: only what transformers needs moves. `kernels` 0.19.3 and `tomlkit` 0.15.3 joined both trees: 75 / 94 and 53 / 72 packages.

| Family | Requirements | Packages, `cpu` / CUDA | Advisories | Licenses that are not permissive |
| --- | --- | --- | --- | --- |
| diffusers: image, edit, video, music | `diffusers==0.43.0`, `transformers`, `accelerate`, `ftfy`, torch | 51 / 70; 73 / 92 with VoxCPM2's list, on `cu130` since 2026-12-14; 75 / 94 since 2026-12-24 | None | NVIDIA's, in the CUDA build |
| Qwen3-TTS: speech, replaced | `qwen-tts==0.1.1`, torch | 88 / 107 | `transformers` 4.57.3: 4 high, 1 moderate, 1 unrated; `accelerate` 1.12.0: 1 moderate; Pillow 12.3.0: 5 critical, 24 high, 14 moderate, 19 unrated, all fixed in 13.0.0 | `soxr` (LGPL-2.1-or-later); libsndfile (LGPL-2.1) in `soundfile`; NVIDIA's, in `cu132` |
| Qwen3-TTS without its pins (decision 18), replaced | `qwen-tts==0.1.1` with `--no-deps`; `transformers==5.24.1`, `accelerate==1.16.0`, `librosa`, `torchaudio`, `soundfile`, `sox`, `onnxruntime`, `einops`, torch | 68 / 87 | None | `soxr` and libsndfile, as above; NVIDIA's, in `cu132` |
| VoxCPM2's declared tree, not used | `voxcpm==2.0.3`, `transformers==5.24.1`, `accelerate==1.16.0`, torch | 169, five of them from source (`argbind`, `antlr4-python3-runtime`, `jieba`, `oss2`, `crcmod`) | `datasets` 3.6.0: [1 moderate](../web/osv/hugging-face-datasets-folder-based-builders-allow-path-traversal-through-file-na.md); `fsspec` 2025.3.0, which it pins: [1 high](../web/osv/fsspec-server-side-template-injection-in-referencefilesystem-leads-to-remote-cod.md), fixed only past that pin | — |
| VoxCPM2: speech (decision 18, revised) | `voxcpm==2.0.3` with `--no-deps`; `transformers==5.27.1` (5.24.1 until 2026-12-24), `torchaudio`, `einops`, `pydantic`, `safetensors`, `tqdm`, `librosa`, `soundfile`, `huggingface-hub`, `numpy`, torch | 62 / 81 alone; it joins diffusers' environment | None | `soxr` and libsndfile; NVIDIA's, in `cu132` |
| TripoSG: 3D, dropped (decision 16) | `diffusers==0.43.0`, `transformers`, `einops`, `scipy`, `scikit-image`, `jaxtyping`, `omegaconf`, `typeguard`, `trimesh`, and BiRefNet's `timm`, `kornia`, `torchvision`; torch | 62 / 81 | None | TripoSG's own code; NVIDIA's, in `cu132` |
| TripoSR: 3D | `transformers==5.27.1` (5.24.1 until 2026-12-24), `einops`, `omegaconf`, `trimesh`, `scikit-image`, `huggingface-hub`, `pillow`, and BiRefNet's `timm`, `kornia`, `torchvision`; torch | 51 / 70, on `cu130` since 2026-12-14; 53 / 72 since 2026-12-24 | None | NVIDIA's, in the CUDA build |

- **Install scripts:** none run. Every package resolved to a wheel (`--only-binary=:all:`), and installing a wheel runs no code.
- **Hosts:** `files.pythonhosted.org` for every package but torch, `torchvision` and `torchaudio`, which come from `download-r2.pytorch.org` with a variant. The CUDA libraries come from PyPI in both cases.
- **The `cu130` trees** add `cuda-toolkit` 13.0.3, `cuda-bindings`, `cuda-pathfinder`, 15 `nvidia-*` packages and `triton` 3.8.0 (`cu132`'s, until 2026-12-14: `cuda-toolkit` 13.2.2 and `triton` 3.9.0, with `nvidia-cuda-cccl` instead of `nvidia-curand`). Without a constraint, pip picks `cuda-bindings` 13.5.1 and `nvidia-nvjitlink` 13.5.79, uploaded on 2026-12-08 and 2026-12-07; the lock must pin the older 13.5.0 and 13.5.37 that step 2 chose.

#### Summary

| Dependency | Version | License | Owners on PyPI or GitHub | Install scripts | Advisories (OSV.dev, 2026-12-08) |
| --- | --- | --- | --- | --- | --- |
| python-build-standalone | 20261201, CPython 3.12.16, by SHA-256 | MPL-2.0 | Astral (`astral-sh`) | None: an archive | Not on OSV.dev; SLSA provenance |
| torch | 2.14.1, `+cpu` and `+cu130`, since 2026-12-14 (2.15.0, `+cu132`, before) | Apache-2.0 and other permissive ones; NVIDIA's for the CUDA libraries | 4, organization `meta-platforms` | None: wheels | None (2026-12-14) |
| `download.pytorch.org` | The `cpu` and `cu130` indexes | Data | PyTorch | — | — |
| diffusers | 0.43.0 | Apache-2.0 | 4 | None: wheel | None |
| transformers | 5.27.1 since 2026-12-24 (5.24.1 before); 4.57.3 for `qwen-tts` | Apache-2.0 | 6 | None: wheel | 5.27.1: none (2026-12-24). 5.24.1: none on 2026-12-08; 1 high since 2026-12-06, fixed in 5.25.0. 4.57.3: 4 high, fixed only in 5.x |
| kernels, required by transformers since 5.25.0 | 0.19.3, since 2026-12-24 | Apache-2.0; its Rust extension's crates permissive, but two MPL-2.0 | 2 | None: wheel | None (2026-12-24) |
| tomlkit, required by `kernels` | 0.15.3, since 2026-12-24 | MIT | 1, organization `poetry` | None: wheel | None (2026-12-24) |
| accelerate | 1.16.0; 1.12.0 for `qwen-tts` | Apache-2.0 | 4 | None: wheel | 1.16.0: none. 1.12.0: 1 moderate |
| ftfy | 6.3.1 | Apache-2.0 | 3 | None: wheel | None |
| qwen-tts, replaced by `voxcpm` | 0.1.1 | Apache-2.0 | 1 | None: wheel | None for itself; its pins, above |
| voxcpm | 2.0.3, tag `19b6bf7`; installed with `--no-deps` | Apache-2.0 | 1 (`a710128`); author OpenBMB | None: wheel | None; its declared tree, above |
| VoxCPM2's weights | `7936080`, by SHA-256 | Apache-2.0 | OpenBMB | None: data; `audiovae.pth` pickled | — |
| TripoSG's code, dropped | `fc5c409` | Tencent Hunyuan FlashVDM and Tencent Hunyuan community licenses | VAST-AI-Research, last push 2025-04-18 | None: source files | Not on OSV.dev |
| TripoSR's code | `107cefd` | MIT | VAST-AI-Research, last push 2026-06-04 | None: source files | Not on OSV.dev |
| TripoSR's weights | `5b52193`, `model.ckpt` by SHA-256 | MIT | Stability AI | None: data, but pickled | — |
| scikit-image | 0.26.0 | BSD-3-Clause | 3 | None: wheel | None |
| trimesh | 5.2.2 | MIT | 1 | None: wheel | None |
| BiRefNet | `e2bf8e4`, with `timm` 1.0.31, `kornia` 0.9.2, `torchvision` 0.29.1 (0.29.2 until 2026-12-14) | MIT; Apache-2.0; Apache-2.0; BSD-3-Clause | 1 author; 1; 2; 5 | None, but its code runs at load (`trust_remote_code`) | None |
| An MP4 (H.264) encoder: imageio-ffmpeg, chosen by decision 17 over PyAV | 0.8.2 (PyAV: 19.0.2) | GPL, through the FFmpeg it bundles, run as a separate program | 2 (PyAV: 4) | None: wheels | None |

#### Each dependency

- **python-build-standalone 20261201** ([release](../web/python-build-standalone/python-build-standalone-20261201.md)): the latest release, 7 days old on 2026-12-08, immutable. The 3.12.16 archive matches its `digest` and `SHA256SUMS`, and has SLSA provenance from `release.yml` at the release's commit. It bundles pip 26.3.
- **torch 2.14.1** ([PyPI](../web/pypi/torch-2-14-1.md), [PyTorch's index](../web/pytorch/torch-2-14-1-on-pytorch-s-index.md)), since 2026-12-14: published 2026-09-30; no attestation on either host. The PyPI wheel for Linux is itself the CUDA 13.0 build, and PyTorch's newest `cu130` one: 2.15.0 has only `cu132` and `cu134`. Decision 31 of the plan chose it, since the CUDA 13.2 runtime of 2.15.0 ([PyPI](../web/pypi/torch-2-15-0.md), [PyTorch's index](../web/pytorch/torch-2-15-0-on-pytorch-s-index.md)), locked from 2026-12-08, crashed in CUDA's initialization under Salad's WSL2. Its CUDA libraries are under NVIDIA's proprietary license for redistributable components, which decision 2's CUDA wheels imply.
- **`download.pytorch.org`:** the index serves SHA-256 per file and per metadata file, and the files from `download-r2.pytorch.org`. It gives pip no upload time, so `open-key` must read `data-upload-time` itself to apply the minimum age.
- **diffusers 0.43.0** ([PyPI](../web/pypi/diffusers-0-43-0.md)): attested on PyPI. Its export helpers do not encode MP4 by themselves: `export_to_video` uses imageio with imageio-ffmpeg, and `encode_video` uses PyAV's `libx264`.
- **transformers 5.27.1** ([PyPI](../web/pypi/transformers-5-27-1.md)), since 2026-12-24: the latest release, 13 days old; attested. It replaces 5.24.1 ([PyPI](../web/pypi/transformers-5-24-1.md)), locked from 2026-12-08, which [GHSA-p9cj-vqc4-6qf6](../web/osv/transformers-serve-model-pin-bypass-allows-arbitrary-model-loading-and-condition.md) affects (high, fixed in 5.25.0): `transformers serve` ignores its `force_model` pin. Codeman never runs `transformers serve`, but the release policy blocks a high advisory without an exception, and the maintainer chose the upgrade. 4.57.3 ([PyPI](../web/pypi/transformers-4-57-3.md)) is the version `qwen-tts` pins.
- **kernels 0.19.3** ([PyPI](../web/pypi/kernels-0-19-3.md)), since 2026-12-24: Hugging Face's loader of compiled kernels from the Hub, which transformers requires from 5.25.0. Attested; the latest release, 8 days old. Its wheel holds a Rust extension, with a CycloneDX SBOM of its crates. The generator server keeps it from loading anything ([Hub kernels](#hub-kernels)).
- **tomlkit 0.15.3** ([PyPI](../web/pypi/tomlkit-0-15-3.md)), since 2026-12-24: a TOML library, which `kernels` requires. Pure Python, no dependencies; no attestation, which the release policy records but does not require.
- **accelerate 1.16.0** ([PyPI](../web/pypi/accelerate-1-16-0.md)), for CPU offload; 1.12.0 ([PyPI](../web/pypi/accelerate-1-12-0.md)) is `qwen-tts`'s pin.
- **ftfy 6.3.1** ([PyPI](../web/pypi/ftfy-6-3-1.md)): approved on 2026-12-08, after this audit; diffusers' Wan image-to-video fails without it ([pipeline_wan_i2v.py](../web/diffusers/diffusers-src-diffusers-pipelines-wan-pipeline-wan-i2v-py-at-423ab90.md)). It pulls `wcwidth` (MIT).
- **qwen-tts 0.1.1** ([PyPI](../web/pypi/qwen-tts-0-1-1.md)): one owner, no attestation, no release since 2026-02-06. It requires `gradio`, which only its demo imports, and with it 36 packages, FastAPI, Uvicorn and Pillow 12.3.0 among them: without `gradio`, the tree has no Pillow. Decision 18 installed it with `--no-deps` on transformers 5.24.1 and accelerate 1.16.0, if the tiny checkpoint ran on CPU; it did not (step 8), and [VoxCPM2](#voxcpm2-decision-18-revised) replaced it.
- **TripoSG's code** ([NOTICE](../web/vast-ai-research/triposg-notice-at-fc5c409.md), [triposg/LICENSE](../web/vast-ai-research/triposg-triposg-license-at-fc5c409.md), [requirements](../web/vast-ai-research/triposg-requirements-txt-at-fc5c409.md)): not on PyPI; the repository's last commit is `fc5c409`, of 2025-04-18. Its package imports `diffusers`, `transformers`, `torch`, `einops`, `scipy`, `scikit-image`, `jaxtyping`, `omegaconf`, `typeguard`, `trimesh` and `diso`; `opencv-python`, `pymeshlab` and BRIA's RMBG-1.4 only in `scripts/`; `peft` nowhere. `numpy==1.22.3` in its requirements does not install on CPython 3.12, and its package runs with NumPy 2.5.5 untested. Dropped by decision 16.
- **TripoSR's code** ([LICENSE](../web/vast-ai-research/triposr-license-at-107cefd.md), [README](../web/vast-ai-research/triposr-readme-md-at-107cefd.md), [requirements](../web/vast-ai-research/triposr-requirements-txt-at-107cefd.md)): MIT, not on PyPI; `107cefd` is the repository's last commit, of 2026-06-04. Its package imports `torch`, `transformers` (ViT only), `einops`, `omegaconf`, `trimesh`, `huggingface_hub`, Pillow and NumPy, plus [`torchmcubes`](../web/tatsy/torchmcubes-license-at-a9ac95a.md) (MPL-2.0, from Git without a version), `rembg` and `imageio`, which [the patches](#triposrs-patches) remove. `xatlas` and `moderngl` serve only texture baking, `gradio` only the demo. Its requirements pin `transformers==4.35.0` and `Pillow==10.1.0`; Codeman's list does not use them.
- **TripoSR's weights** ([model](../web/hugging-face/stabilityai-triposr-at-5b52193.md)): MIT, one file, `model.ckpt`, 1,677,246,742 bytes, SHA-256 `429e2c6b22a0923967459de24d67f05962b235f79cde6b032aa7ed2ffcd970ee`, a pickle. torch 2.15 loads it with `weights_only=True`, its default: 549 tensors, no code.
- **TripoSR on CPU,** a spot test on 2026-12-08: the patched code with the TripoSR tree's CPU wheels, installed with `--require-hashes` in `python:3.12-slim` for linux/amd64, limited to 4 CPUs and 16 GB. Loading took 14 s; each image about 15 s, then marching cubes 0.3 s at resolution 64, 2.4 s at 128 and 23 s at 256, for GLB files of 0.2, 0.9 and 3.5 MB. Peak memory: 4.7 GB.
- **scikit-image 0.26.0** ([PyPI](../web/pypi/scikit-image-0-26-0.md), [marching cubes](../web/scikit-image/scikit-image-src-skimage-measure-marching-cubes-lewiner-py-at-ee0a7a3.md)): attested. It pulls `imageio`, `tifffile` and `lazy-loader`, all BSD.
- **trimesh 5.2.2** ([PyPI](../web/pypi/trimesh-5-2-2.md), [GLB export](../web/trimesh/trimesh-trimesh-exchange-gltf-init-py-at-28802bd.md)): one owner, attested; it needs only NumPy to write GLB.
- **BiRefNet** ([model](../web/hugging-face/zhengpeng7-birefnet-at-e2bf8e4.md), [timm](../web/pypi/timm-1-0-31.md), [kornia](../web/pypi/kornia-0-9-2.md), [torchvision](../web/pypi/torchvision-0-29-1.md), 0.29.2 until 2026-12-14): 444 MB of F16 safetensors, MIT, one author. `transformers` loads it only with `trust_remote_code=True`, which runs `birefnet.py` from the Hub. Pinning the commit fixes that code; MIT also allows Codeman to keep a copy of `birefnet.py` beside its own code and load the weights with `safetensors` instead. Codeman's generator server imports the pinned file itself, without `trust_remote_code`, and reads the weights with `safetensors` ([TripoSR's patches](#triposrs-patches)).
- **The encoders** ([PyAV](../web/pypi/av-19-0-2.md), [imageio-ffmpeg](../web/pypi/imageio-ffmpeg-0-8-2.md), [soundfile](../web/pypi/soundfile-0-14-0.md)): Pillow writes WebP and trimesh writes GLB, but MP4 with H.264, Opus and MP3 need one of them. Decision 17 chose imageio-ffmpeg's FFmpeg, as a separate process. `soundfile` comes with `voxcpm`'s list.
- **Other licenses in the trees:** MPL-2.0 for `certifi`, `tqdm` and `orjson`, and for two Rust crates in `kernels`' extension (`colored`, `option-ext`), as for python-build-standalone: copyleft per file, for changes to those files only.

#### Finding: TripoSG's model code is under Tencent's licenses

- **Finding:** the repository's root `LICENSE` is MIT, but `triposg/LICENSE`, inside the package that holds the model code, is the Tencent Hunyuan FlashVDM Community License: not licensed in the European Union, the United Kingdom or South Korea, and above 1 million monthly active users only with Tencent's license. `triposg_transformer.py`, the DiT that generates the shape, says it is based on HunyuanDiT under the Tencent Hunyuan Community License, which excludes the European Union. These are the terms for which decision 1 rejected Hunyuan3D 2.1.
- **Why the patches do not help:** they replace the loading and export paths; the transformer is the model.
- **Options:**
  - (a) No 3D on pods for now: decision 1's option (b). The `model-3d` stage waits for a permissive model.
  - (b) Accept TripoSG under Tencent's terms, and document the territories.
  - (c) A time-boxed search for an image-to-3D model whose weights and code are both MIT or Apache-2.0, audited like this one, before deciding between (a) and a replacement.
- **Recommendation:** (c), falling back to (a). (b) contradicts the reason Hunyuan3D 2.1 was rejected.
- **Answer (2026-12-08):** (c), with TripoSR, MIT end to end once [its patches](#triposrs-patches) drop `torchmcubes`. TripoSG is dropped.

#### Finding: H.264 needs a GPL encoder

- **Finding:** decision 9 writes video as MP4 with H.264. The PyPI wheels that encode H.264 bundle GPL code: PyAV 19.0.2 links `libx264` and `libx265` (GPL-2.0-or-later) into FFmpeg's libraries, loaded into the Python process; imageio-ffmpeg 0.8.2 ships a static FFmpeg built with `--enable-gpl --enable-version3` (GPL-3.0), run as a separate program. Neither is in the approved list.
- **Options:**
  - (a) imageio-ffmpeg's FFmpeg, run as a separate process that the generator server feeds raw frames and samples through a pipe. Codeman neither links nor ships it: the pod downloads it from PyPI by hash. It also encodes Opus and MP3, and it has no Python dependencies.
  - (b) PyAV, loaded into the generator server's process: GPL libraries inside Codeman's Python program.
  - (c) WebM with VP9 or AV1 instead of H.264. The same wheels bundle `libx264` anyway, so this avoids the GPL only with an FFmpeg that Codeman builds and publishes itself, a new build and release pipeline.
- **Recommendation:** (a), as a new dependency to approve. imageio-ffmpeg does not build the binary: its release script downloads it, so the audit of its pin should record where that comes from.
- **Answer (2026-12-08):** (a). The GPL applies only to that program, which Codeman neither links nor ships.

#### Finding: `qwen-tts` pins releases with high advisories

- **Finding:** `qwen-tts` 0.1.1 requires exactly `transformers==4.57.3` and `accelerate==1.12.0`, its latest release. transformers 4.57.3 has four high advisories: [GHSA-29pf-2h5f-8g72](../web/osv/huggingface-transformers-vulnerable-to-remote-code-execution.md) (fixed in 5.3.0), [GHSA-fgcw-684q-jj6r](../web/osv/huggingface-transformers-arbitrary-code-execution-during-model-initialization-in.md) (5.5.0), [GHSA-xrqw-3rrv-vx5w](../web/osv/transformers-save-pretrained-path-traversal-allows-arbitrary-file-writes-through.md) (5.10.0) and [GHSA-x9r9-c232-4q39](../web/osv/hugging-face-transformers-downloads-custom-generation-code-before-trust-consent.md) (last affected 5.8.1). The release policy blocks a high advisory without an exception. Through `gradio`, the tree also gets Pillow 12.3.0, with 5 critical and 24 high advisories, fixed in 13.0.0.
- **Options:**
  - (a) Install `qwen-tts` with `--no-deps` and Codeman's own list: transformers 5.24.1, accelerate 1.16.0, without `gradio`. Its modeling code subclasses transformers' internals, so this works only if a CPU run of the tiny Qwen3-TTS checkpoint passes.
  - (b) Keep its pins, without `gradio`, and add an exception per advisory with its reason: the pod loads one model at a pinned commit, by hash, with no remote code, no Trainer, no LightGlue, no custom generation and no `save_pretrained`.
  - (c) VoxCPM2, the alternative of decision 1, after its own audit.
- **Recommendation:** (a) if the spot test passes, else (b). Either way, `gradio` is left out.
- **Answer (2026-12-08):** (a), provided step 8's CPU test with the tiny checkpoint passes; if it fails, step 8 stops and reports. `soxr` and libsndfile (LGPL), loaded as dynamic libraries, are approved.
- **Step 8's test (2026-12-08): (a) fails.** The `qwen-tts-cpu` lock, installed with `--require-hashes --no-deps` in `python:3.12-slim` for linux/amd64, offline (`--network none`), 4 CPUs, with `optimum-intel-internal-testing/tiny-random-qwen3-tts-customvoice`:
  1. `import qwen_tts` fails: its 12 Hz tokenizer calls `@check_model_inputs()`, which transformers 5.24.1 takes only without parentheses.
  2. With that worked around in the test, building the model fails: its configurations lack `pad_token_id`, which transformers 5 no longer gives every configuration.
  3. Then its rotary embedding asks `ROPE_INIT_FUNCTIONS` for `"default"`, which transformers 5 removed.
  4. Then its speech tokenizer's encoder, built on transformers' Mimi model, assigns `upsample`, a read-only property in 5.24.1.

  Each fix reaches into transformers' internals, and more may follow. For comparison, (b)'s tree in the same container (transformers 4.57.3 and accelerate 1.12.0, with pip's huggingface-hub 0.36.2 and tokenizers 0.22.2, no `gradio`) runs it: 8.4 s to load, 3.6 s for 64 codec tokens, about 5 s of 24 kHz audio. Either way, no separate tokenizer repository is needed: the 12 Hz speech tokenizer loads from the model's own `speech_tokenizer/` folder.
- **Answer revised (2026-12-09):** (c), [VoxCPM2](#voxcpm2-decision-18-revised). (b)'s advisory exceptions are not wanted. OmniVoice, evaluated too, is rejected: its weights are CC-BY-NC, and its Higgs Audio v2 codec is capped at 100,000 annual users ([OmniVoice](../web/hugging-face/k2-fsa-omnivoice-at-3fc979d.md)).

#### VoxCPM2 (decision 18, revised)

Audited on 2026-12-09, when the maintainer replaced Qwen3-TTS with it.

- **The model** ([`openbmb/VoxCPM2` at `7936080`](../web/hugging-face/openbmb-voxcpm2-at-7936080.md)): Apache-2.0, stated in the card (the repository has no license file; the code's [LICENSE](../web/openbmb/voxcpm-license-at-19b6bf7.md) is Apache-2.0). 2.29 billion parameters in BF16: `model.safetensors` (4.58 GB) and `audiovae.pth` (377 MB), a pickle that `voxcpm` loads with `weights_only=True`. Its tokenizer and audio VAE are in the same repository; `tokenization_voxcpm2.py` is not loaded, so no `trust_remote_code`. Text in, 48 kHz audio out, 30 languages.
- **The package** ([`voxcpm` 2.0.3](../web/pypi/voxcpm-2-0-3.md), [pyproject.toml](../web/openbmb/voxcpm-pyproject-toml-at-19b6bf7.md)): one owner on PyPI, attested by GitHub Actions from `OpenBMB/VoxCPM`'s `publish-to-pypi.yml`; the wheel's modules match tag `2.0.3`, commit `19b6bf7`. A wheel: no install script.
- **Its declared tree is not installed:** it needs `gradio`, `datasets<4` (3.6.0, a moderate advisory), which pins `fsspec` 2025.3.0 (a high one), and five packages that exist only as source and build on install. For inference the wheel imports only `torch`, `torchaudio`, `transformers` (`LlamaTokenizerFast`), `huggingface_hub`, `numpy`, `einops`, `pydantic`, `safetensors`, `tqdm` and `librosa` ([core.py](../web/openbmb/voxcpm-src-voxcpm-core-py-at-19b6bf7.md), [voxcpm2.py](../web/openbmb/voxcpm-src-voxcpm-model-voxcpm2-py-at-19b6bf7.md)). Codeman installs it with `--no-deps` on that list: 62 packages on CPU, 81 with CUDA, no advisory. Text normalization (`wetext`, `inflect`) and the denoiser (`modelscope`) are left out.
- **One environment with diffusers:** it accepts transformers 5.24.1, accelerate 1.16.0 and torch 2.15.0 unpatched (torch 2.14.1 and torchaudio 2.11.0 since 2026-12-14, not tested by hand; transformers 5.27.1 since 2026-12-24, by the [spot test](generator-server.md#spot-tests-on-cpu) with the tiny random VoxCPM2), and its list resolves to the same versions as diffusers' where they meet, so the `diffusers` family's lock holds it ([re-lock the generators](#re-lock-the-generators)).
- **Host memory:** the package builds the model in float32 before it casts it to BF16, about 9 GB of host memory. Codeman's generator server sets torch's default dtype to BF16 while it builds it.
- **On CPU,** a spot test on 2026-12-09: Codeman's list, installed with `--require-hashes` in `python:3.12-slim` for linux/amd64, offline, 4 CPUs, BF16 as default dtype while building. Loading took 72 s; 144 s for 4.5 s of English speech, 105 s for 3.5 s of Portuguese; peak memory 8.9 GB. About 30 times slower than real time: CPU is a fallback only.
- **The e2e suite** has no tiny VoxCPM2 on the Hub: its image generates a tiny random one from the pinned `config.json` with a fixed seed (decision 11).

#### Hub kernels

Found on 2026-12-24, with transformers 5.27.1 ([Upgrade transformers](../plans/2026-12-24-upgrade-transformers-in-the-generators-locks.md#steps)).

- **What changed:** from 5.25.0, transformers requires `kernels`, and `from_pretrained` defaults to `use_kernels=True` while `USE_HUB_KERNELS` is unset ([modeling_utils.py](../web/transformers/transformers-src-transformers-modeling-utils-py-at-7c10499.md)). 5.24.1 defaulted to `False`.
- **What it would do:** on a GPU, replace layers such as RMSNorm, SiLU or rotary embeddings with compiled kernels from `kernels-community` repositories on the Hub, chosen by version, not by a revision Codeman pins ([hub_kernels.py](../web/transformers/transformers-src-transformers-integrations-hub-kernels-py-at-7c10499.md)). That is code outside the locks and the manifest, and the server runs offline. On CPU no kernel maps, so the e2e suite cannot show it.
- **What Codeman does:** the generator server sets `USE_HUB_KERNELS=NO` with its offline variables ([the generator server](../inference/generator-server.md)), which keeps 5.24.1's behavior: models keep their own layers.

#### TripoSR's patches

Decision 16's patches, at `107cefd`, applied by Codeman's generator server (step 8) at run time, in [`triposr_family.py`](../../generators/server/codeman_generators/triposr_family.py): TripoSR's files are imported as downloaded, so they keep the manifest's SHA-256, which the server checks before it imports them. TripoSG's, listed by the first audit, were dropped with it.

1. **Marching cubes:** `tsr/models/isosurface.py` imports `torchmcubes`; a stand-in module answers that import with `skimage.measure.marching_cubes`. It returns the vertices in `torchmcubes`' axis order, which the helper reorders (`[2, 1, 0]`), and reverses scikit-image's face winding, since reordering the axes mirrors the mesh. Step 8's spot test checked it through TripoSR's helper: a ball off the centre lands at its centre, with a positive volume, so its faces point outwards.
2. **Loading:** `model.ckpt` is loaded with `torch.load(..., weights_only=True)`. Its image encoder's keys use transformers 4.x's ViT names (`encoder.layer.N.attention.attention.query`, `…output.dense`, `…intermediate.dense`); transformers 5.24.1, and 5.27.1 since 2026-12-24, refuses them until they are renamed to 5.x's (`layers.N.attention.q_proj`, `…attention.o_proj`, `…mlp.fc1`, `…mlp.fc2`).
3. **The image encoder's configuration:** `DINOSingleImageTokenizer` downloads `facebook/dino-vitb16`'s `config.json` from the Hub at load. Codeman builds that ViT-B/16 configuration itself and hands it to the tokenizer in place of the download, so nothing is fetched; its weights are TripoSR's own.
4. **Background removal:** `tsr/utils.py` imports `rembg` and `imageio` at the top. A stand-in `rembg` that refuses any call answers the first; `imageio`, in the tree through scikit-image, imports unused. Images without a transparent pixel go through BiRefNet (decision 1), whose pinned `birefnet.py` the server imports as a module of its own, without `trust_remote_code`, and whose weights it reads with `safetensors`; step 8's spot test ran it on CPU. The rest of the preprocessing, `resize_foreground` and the grey fill, needs only NumPy and Pillow.
5. **No texture baking:** `tsr/bake_texture.py` (`xatlas`, `moderngl`) is left out; meshes carry vertex colours (`extract_mesh(..., has_vertex_color=True)`).
6. **Export:** GLB with `trimesh`.
7. **Requirements:** Codeman's own list, the TripoSR row [above](#how-the-trees-were-resolved), not TripoSR's file.

#### Re-lock the generators

The locks and the manifest are committed in `generators/`, and pods download them from Codeman's commit:

| File | What it pins |
| --- | --- |
| `generators/manifest.json` | Python, by URL and SHA-256; each family's locks, by path and SHA-256, and TripoSR's code at its commit; each model's files at a pinned revision, by URL, size and SHA-256. A model without `kind` is its family's helper, such as BiRefNet |
| `generators/locks/<family>-<variant>.json` | Every wheel of a family for `cpu` or `cu130`, by URL and SHA-256, which the pod installs with `--require-hashes --no-deps` |

To change a version, a model or a family:

1. Edit the requirements, models and dates at the top of [`scripts/lock-generators.ts`](../../scripts/lock-generators.ts): `UPLOADED_PRIOR_TO` at least 7 days before the day you lock. The script holds every package at the version the committed locks give it, but for those a requirement pins: to move a family's whole tree, delete its locks first.
2. Run `node scripts/lock-generators.ts`. It needs Docker and the network, and takes several minutes: pip resolves each family as [above](#how-the-trees-were-resolved), and the Hub's API lists each model's files, downloading those it keeps in git to hash them. Nothing downloaded runs.
3. Audit what changed, as for any dependency, and record it in the [audit log](#audit-log). A new model also needs its page in `docs/web/hugging-face/`.
4. Run `npm test`. The release policy checks the locks again on every run of a group's pod ([release policy](../security/release-policy.md#a-groups-generators)).

## The local runner image

Audited on 2026-10-19 for the [plan to run Actions locally](../plans/2026-10-19-run-github-actions-locally.md#audit); moved to Ubuntu 26.04 on 2026-11-25, for step 4 of the [Ubuntu 26.04 review](../plans/2026-11-05-review-codeman-on-ubuntu-26-04.md#steps).

- **What:** [`docker/runner/Dockerfile`](../../docker/runner/Dockerfile), a stand-in for GitHub's `ubuntu-26.04` runner (`ubuntu-24.04`'s until 2026-11-25), built and run by `scripts/runner.sh` ([running Actions locally](local-actions.md)). It is never published, and CI does not use it.
- **Why:** the [sandbox](../glossary.md#sandbox) test needs Linux, a runner user with passwordless `sudo`, and the image's permissions and `PATH`. A plain image with `docker run` reproduces them; act, `actions/runner` and `github/local-action` were not adopted (see the plan's audit).
- **Version and pin:**
  - `ubuntu:resolute-20261105.1`, Ubuntu 26.04, by its index digest `sha256:d66b366dac61b575bee2aef07e9c26e8070096fbe84a3d4d3eb0da069b5d76db` ([the image](../web/docker-hub/ubuntu-resolute-20261105-1.md)). It replaced `ubuntu:noble-20260930.1` on 2026-11-25 ([audit log](#audit-log)).
  - Node.js and npm come from `node:24.22.1-bookworm-slim`, by digest.
  - `ca-certificates`, `git`, `sudo`, `sudo-rs`, `bubblewrap`, `procps` and `unzip` come from Ubuntu's archive at build time, not pinned: apt checks them against the archive's signed indexes. The build fails unless `/usr/bin/sudo` is `sudo-rs`, `cp` GNU's and `dd` uutils', as on GitHub's `ubuntu-26.04` ([running Actions locally](local-actions.md#how-far-it-is-from-githubs-runner)).
- **Transitive code:** the packages' dependencies, from Ubuntu. No npm package is added: the container runs `npm ci` from `package-lock.json`, with the repository's `.npmrc`.
- **Permissions:** the container gets the working tree read-only, which it copies, and the network, for `npm ci`. It gets no Docker socket. It gets `SYS_ADMIN` and no seccomp or AppArmor profile, which the agent's jail needs to create namespaces and mount ([running Actions locally](local-actions.md#run-the-tests)). It needs a Docker daemon on the developer's machine: Docker Engine is Apache-2.0, and Docker Desktop's subscription terms apply to the developer's organization.

## The end-to-end test suite

Audited on 2026-10-20 for the [end-to-end test suite plan](../plans/2026-10-20-end-to-end-test-suite.md#audit). What it adds runs only on a developer's machine, or on [GitHub's runner when the maintainer starts it](e2e/suite.md#on-github-actions), under `e2e/`: none of it reaches `dist/`, a real pod or a target repository. Firestore's emulator image is under [Firestore's emulator](#firestores-emulator), and `yaml` under [Development](#development). Already audited and reused: the catalog's `ollama/ollama:0.40.10`, `node:24.22.1-bookworm-slim` (`node:24.21.0-bookworm-slim` at the audit) and `ubuntu:resolute-20261105.1` (`ubuntu:noble-20260930.1` at the audit). The e2e pods download the catalog's Node.js, 24.22.1, from the suite's fake nodejs.org, which `seed-node` fills from nodejs.org once, checked against its SHA-256.

### act

- **What:** [nektos/act](https://github.com/nektos/act), which reads `.github/workflows/` and runs each job in a Docker container.
- **Why:** the e2e suite's smoke scenarios, `pods/ollama-keep-and-release.act` and `security/set-env-in-agent-output.act`, run the real templates and Codeman's workflows under it, on success paths only (decision 10). The other scenarios run on the suite's own workflow simulator. This reverses decision 1 of [Run GitHub Actions locally](../plans/2026-10-19-run-github-actions-locally.md#decisions) for those scenarios only. How the driver runs it: [under act](e2e/suite.md#under-act).
- **Version and pin:** 0.2.89, the latest release (2026-06-01), installed from Homebrew's bottle, whose SHA-256 the formula records ([formula](../web/homebrew/formula-act.md)). The [e2e workflow](../../.github/workflows/e2e.yml) installs the same release's Linux file, checked against its SHA-256 ([the release](../web/nektos/act-v0-2-89.md)). Its source was read at the tag's commit `4f41128` ([cmd/root.go](../web/nektos/act-cmd-root-go-at-4f41128.md), [run_context.go](../web/nektos/act-pkg-runner-run-context-go-at-4f41128.md), [gh.go](../web/nektos/act-pkg-gh-gh-go-at-4f41128.md)).
- **License and maintenance:** MIT, community maintained. No commit on `master` since 2026-06-01.
- **Transitive code:** one Go binary, with 38 direct and 61 indirect modules ([audit of 2026-10-19](../plans/2026-10-19-run-github-actions-locally.md#audit)).
- **Known vulnerabilities:** CVE-2026-34041 (`::set-env::` and `::add-path::` processed from any step's output, [advisory](../web/nektos/set-env-and-add-path-workflow-commands-unconditionally-processed.md)) and CVE-2026-34042 (an unauthenticated cache server on every interface, [advisory](../web/nektos/remote-code-execution-possible-actions-cache-server-allows-malicious-cache-injec.md)), both fixed in 0.2.86.
- **Permissions:** it drives the Docker daemon. By default it mounts the Docker socket into each job, starts a cache server on the LAN address, binds its artifact server there too, and asks `api.nektosact.com` for notices at each start ([notices.go](../web/nektos/act-cmd-notices-go-at-4f41128.md)). The e2e driver passes `--container-daemon-socket -`, `--no-cache-server`, `--pull=false` and `ACT_DISABLE_VERSION_CHECK=1`, uses the fake GitHub's artifact API instead of act's server, and binds nothing beyond `127.0.0.1` ([step 6.1](../plans/2026-10-20-end-to-end-test-suite.md#61-add-the-act-driver)).
- **Actions:** the four actions Codeman's workflows pin, cloned once into the driver's action cache from github.com, anonymously, or from local clones, and checked out at their pinned commits (`node e2e/runtime/act/fill-cache.ts`). act runs in offline mode, and the driver checks every pin is there before act starts.

> [!WARNING]
> When no `GITHUB_TOKEN` secret is given, act runs `gh auth token` on the host and injects the developer's real token into the jobs ([gh.go](../web/nektos/act-pkg-gh-gh-go-at-4f41128.md)). An action missing from its cache is cloned with the `GITHUB_TOKEN` secret as the password, from github.com when no other host is given. The driver always passes a fake token and explicit env, secret and variable files, from an empty directory, in offline mode with every pinned action checked in its cache before act starts.

Other limits, from the plan's [spike 0.2](../plans/2026-10-20-end-to-end-test-suite.md#02-results):

- act reads `.env`, `.secrets`, `.vars`, `.input` and `.actrc` from its working directory, `.actrc` from the home directory, and writes its configuration and cache in the home directory; the driver runs it from an empty directory, with its home, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME` and `TMPDIR` in its own, and a `PATH` with no `gh`.
- Its `act-toolcache` volume, mounted on `/opt/hostedtoolcache`, is world-writable and shared by every job: invocations run one at a time, each with a new volume the driver labels as its own; it refuses to remove one it did not make.
- A failed job inside a reusable workflow stops the whole run, so failure scenarios run only on the simulator. A skipped job's outputs are their unevaluated text, so no scenario with a decision to answer runs under act. It evaluates a job's matrix before its `if:`. It ignores `permissions`, `concurrency` and `timeout-minutes`, and has no OIDC. The list, with what each changes: [act's limits](e2e/suite.md#acts-limits).

### vLLM's CPU image

- **What:** vLLM's official CPU image, `vllm/vllm-openai-cpu`, which its CPU installation page names for pre-built images ([cpu.x86.inc.md](../web/vllm/docs-getting-started-installation-cpu-x86-inc-md-at-v0-32-0.md)).
- **Why:** the e2e vLLM pod runs the vLLM version Codeman pins, on the developer's CPU, so the gateway's fit, the K/V cache's capacity and `/metrics` are vLLM's own.
- **Version and pin:** `v0.32.0`, by its index digest `sha256:ffaba3989b9b96d95a576143c872a4110ce9800f5199b6a36eb27bdff1cbbe05`; linux/amd64 manifest `sha256:827ef38187f9b52f2bb838695ef815ec5b65f4bf3e4c061b002b2b0a19cb0701`, 1.72 GB compressed, pushed 2026-10-18, 12 days before it was pinned ([the image](../web/docker-hub/vllm-vllm-openai-cpu-v0-32-0.md)). It replaced `v0.31.0` (`sha256:495c84fe…`) on 2026-10-30, with the catalog's vLLM.
  - On x86 it chooses AVX-512 or AVX2 kernels at run time ([platform](../web/vllm/vllm-platforms-cpu-py-at-v0-32-0.md)).
  - Its K/V cache's size is set by `VLLM_CPU_KVCACHE_SPACE`; otherwise it takes a fraction of the container's memory ([CPU](../web/vllm/cpu.md), [worker](../web/vllm/vllm-v1-worker-cpu-worker-py-at-v0-32-0.md), [memory](../web/vllm/vllm-utils-cpu-resource-utils-py-at-v0-32-0.md)).
- **License and maintenance:** Apache-2.0, from [vllm-project/vllm](https://github.com/vllm-project/vllm)'s build, as the [GPU image](#vllm-in-codemans-vllm-pod-image).
- **Transitive code:** PyTorch for CPU, Ubuntu 22.04's packages, tcmalloc and Intel's OpenMP runtime, and gcc 15, from vLLM's build. The e2e image adds the suite's tee and a Node.js binary for it, `node:24.21.0-bookworm-slim`'s, off the `PATH`; the pod's bootstrap downloads its own Node.js and the gateway.
- **Known vulnerabilities:** those of vLLM 0.32.0, [above](#vllm): none on OSV.dev on 2026-10-30. It serves only the e2e suite's Compose network.
- **Permissions:** it runs as root in its container. With `HF_HUB_OFFLINE=1`, it reads the model from a volume filled once.

### The e2e models

The same model on both engines: Qwen2.5 0.5B Instruct, small enough for a CPU, with a Hermes tool-call template. What matters to the suite is the engines' concurrency and context, not the model's replies, which the tee scripts.

| Model | Engine | Pin | Size | License |
| --- | --- | --- | --- | --- |
| `qwen2.5:0.5b` | Ollama | Manifest `sha256:a8b0c51577010a279d933d14c2a8ab4b268079d44c5c8830c0a93900f1827c67` ([manifest](../web/ollama/qwen2-5-0-5b.md)) | 398 MB, GGUF Q4_K_M | Apache-2.0 |
| `Qwen/Qwen2.5-0.5B-Instruct` | vLLM | Commit `7ae557604adf67be50417f59c2c2f167def9a775` ([model](../web/hugging-face/qwen-qwen2-5-0-5b-instruct-at-7ae5576.md)) | 988 MB, safetensors bf16 | Apache-2.0 |

- **Why:** 24 layers with 2 K/V heads of size 64 make 12 KB of K/V per token, so a 32,768-token context fits several seats in the VM's memory. `qwen3:0.6b` (112 KB per token) and `smollm2:135m` (no tool-call template) were not chosen.
- **Pin:** a tag or `main` can move. The one-shot seed services of the Compose file check the manifest's digest and the Hugging Face commit before any scenario runs.
- **Ollama's layout:** Ollama 0.40.10 keeps a pulled manifest's bytes as a blob, links it from `manifests-v2/`, which it reads first, and writes its own copy under `manifests/` for older releases, whose bytes differ ([manifest.go](../web/ollama/manifest-manifest-go-at-v0-40-10.md), [paths.go](../web/ollama/manifest-paths-go-at-v0-40-10.md)). `seed-ollama` checks the digest on the one under `manifests-v2/`. Ollama adds `metadata/` on its first listing of a model, and answers `/api/tags` with 500 while it cannot write it. The pods mount the volume read-only, so `seed-ollama` lists the model once after pulling it.
- **Data:** the downloads are public and unauthenticated, from `registry.ollama.ai` and the Hugging Face Hub, once per machine. Neither model is gated.

### Docker Compose

- **What:** Docker's tool that starts a set of containers, networks and volumes from one file. The e2e suite uses its profiles, health checks with `up --wait`, named volumes, memory limits and an internal network ([services](../web/docker/define-services-in-docker-compose.md), [networks](../web/docker/define-and-manage-networks-in-docker-compose.md), [volumes](../web/docker/define-and-manage-volumes-in-docker-compose.md), [deploy](../web/docker/compose-deploy-specification.md), [profiles](../web/docker/learn-how-to-use-profiles-in-docker-compose.md), [`up`](../web/docker/docker-compose-up.md)).
- **Version and pin:** not pinned: it comes with the developer's Docker, or on GitHub's runner with its image. The audit's machine has v5.1.0, bundled with Docker Desktop 4.66.1 ([release](../web/docker/compose-v5-1-0.md)).
- **License and maintenance:** Apache-2.0, [docker/compose](https://github.com/docker/compose), maintained by Docker, with a release every few weeks.
- **Known vulnerabilities:** one published advisory, CVE-2025-62725 (high), fixed in v2.40.2.
- **Permissions:** it runs as the developer and drives the Docker daemon, as `docker` does. No container of the suite gets the Docker socket (decision 2).

### GitHub CLI

- **What:** `gh`, GitHub's command-line client, which the `run:` steps of Codeman's workflows call: the commit check, `next-run`, `dispatch` and `forward-review`.
- **Why:** the e2e runner image runs those steps against the fake GitHub, with `GH_HOST` on it, so `gh`'s own calls, such as its GraphQL query for the default branch, meet the fake's token permissions (decision 8). A shim would hide them.
- **Version and pin:** v2.102.0, of 2026-09-30, the newest release at least two weeks old on 2026-10-20 ([release](../web/github-cli/cli-v2-102-0.md)). The image downloads the Linux archive and checks its SHA-256, from the release's checksums file:
  - `gh_2.102.0_linux_amd64.tar.gz`: `bb766f710eef8ede859c18578c72c327597cd4c8a85b06001b1f3843c6019386`;
  - `gh_2.102.0_linux_arm64.tar.gz`: `7862c86c72f43df3a2d93ddde6f473285b4e2af61b494849846827e513ef6484`.

  The release's build attestations were not verified.
- **License and maintenance:** MIT, [cli/cli](https://github.com/cli/cli), maintained by GitHub, with a release every few weeks.
- **Transitive code:** one Go binary, with 61 direct and 118 indirect modules.
- **Known vulnerabilities:** 17 published advisories, each fixed at or before v2.102.0, which fixes four. v2.102.1, of 2026-10-20, only updates the Go toolchain.
- **Permissions:** it runs in the e2e runner image's jobs, with the fake GitHub's tokens only.

## Backend

Audited on 2026-10-07 for the [backend plan](../plans/2026-10-07-firestore-backend.md). No npm package is added (decision 2):

- Firestore's REST API, STS and IAM Credentials are called with `fetch`.
- GitHub's OIDC token comes from `@actions/core`, already a dependency.
- `firebase-admin` and `@google-cloud/firestore` were not adopted: each brings a large tree (gRPC, Google's auth library) for the few calls Codeman makes.

### Cloud Firestore, in a Firebase project

- **What:** Google's managed document database, with transactions and a free daily quota, reached over HTTPS ([usage and limits](../web/firebase/usage-and-limits.md)). Codeman uses the project's `(default)` database, Standard edition, in Native mode.
- **Why:** it holds what jobs share across runs and repositories, atomically: the [ledger](../glossary.md#ledger) with its budget reservations, the [pod registry](../glossary.md#pod-registry) with its leases, the Serverless endpoints' runs, the board and the batches. GitHub cannot hold it, and the responsible person wants no Codeman service to host.
- **Data** ([data layout](../backend/data-layout.md)):
  - Codeman's records of runs (repository and task numbers, stages, models, limits, costs, tokens, pods) and events;
  - the pods it created (model, GPU type, image, leases);
  - each repository's ready tasks on the board (repository, task numbers, stages) and the batches;
  - the [cache of fits](../glossary.md#cache-of-fits): the context each pod's model fitted its GPU with.

  No secret, no code, no issue text.
- **Credentials:** none stored.
  - Jobs act as a service account through Workload Identity Federation ([deployment pipelines](../web/google-cloud/configure-workload-identity-federation-with-deployment-pipelines.md)).
  - The service account has only Cloud Datastore User (`roles/datastore.user`, [IAM roles](../web/firebase/identity-and-access-management-iam.md)). Its tokens last an hour, scoped to Firestore.
  - The security rules deny every client ([rules](../web/firebase/get-started-with-cloud-firestore-security-rules.md)).
- **Spending:** none within the free quota ([cost](../backend/backend.md)), which applies to one database per project ([billing](../web/firebase/understand-cloud-firestore-billing.md)). A project without a billing account cannot go beyond it.
- **Terms:** Google Cloud's and Firebase's terms. Google's documentation is CC BY 4.0, so the pages in `docs/web/` are copies.

### Firestore's emulator

- **What:** Google's `cloud-firestore-emulator` jar, which the Firebase CLI downloads into `~/.cache/firebase/emulators/`. It runs on Java 21.
- **Why:** only for Codeman's tests, on a developer's machine: the contract tests run against it when it is there ([Firestore's emulator](guide.md#firestores-emulator)).
- **Version and pin:** v1.22.0, in the e2e emulator image (decision 3 of the [e2e plan](../plans/2026-10-20-end-to-end-test-suite.md#answered-in-review)), which the store's tests reach through `FIRESTORE_EMULATOR_HOST`. Without it, they use the newest jar in Firebase's cache, which Codeman does not install. CI does not run it.
  - The jar: `https://storage.googleapis.com/firebase-preview-drop/emulator/cloud-firestore-emulator-v1.22.0.jar`, 136,707,194 bytes, SHA-256 `9b6498b7f62714d67f48f59b3818883cd682dbcd46b9f59511de81c97bb5166c`, as firebase-tools 15.34.0 records it ([emulator info](../web/firebase/firebase-tools-downloadableemulatorinfo-json-at-48f511a.md)). The image's Dockerfile checks it with `ADD --checksum` ([Dockerfile reference](../web/docker/dockerfile-reference.md)).
  - The base: `eclipse-temurin:21.0.12_8-jre-noble`, by its index digest `sha256:7739f0ffce786528961eea6bf46d9610ee968ac6127c9b2e93494757bdecce9f` ([the image](../web/docker-hub/eclipse-temurin-21-0-12-8-jre-noble.md)): Eclipse Temurin's Java 21 runtime on Ubuntu Noble, about 100 MB compressed. Its newer build, `21.0.12.1_1` of 2026-10-17, was under two weeks old.
  - Not `google/cloud-sdk:emulators`: 452 MB with gcloud, Python and every emulator, re-pushed weekly, the jar's version hidden.
- **Permissions:** Temurin's image sets no user, so the container runs as root unless the e2e image sets one. It listens on the e2e suite's Compose network only, and holds no credential: the fake Google's token, `owner`, is what the emulator takes as an administrator.

## The Mac app

What enters [the Mac app](../operator/mac-app.md) or builds it, in `app/` and `src/app-build/`. The action, the CLI of a clone and the pods use none of it, and CI does not build it.

| What | Version | Source, and how it is checked | License |
| --- | --- | --- | --- |
| Flutter | 3.50.4, `fd84ba6db81a704a5cc59ea539c3ecc244c930b3`, with Dart 3.14.4 | Flutter's archive, by the SHA-256 of [its release list](../web/tools/flutter.md) | BSD-3-Clause |
| [`material_ui`](../web/pub-dev/material-ui-1-14-0.md) | 1.14.0 | pub.dev, `78e38fa3f51c5210da9f4880a5ced6104286d03bec9852bc36339f204e80c626` | BSD-3-Clause |
| [`cupertino_ui`](../web/pub-dev/cupertino-ui-1-1-8.md), which `material_ui` brings | 1.1.8 | pub.dev, `97e193a476a8aae209594f9378dfffe4912ab9a4fe9616a8caacdcb788a8133f` | BSD-3-Clause |
| [`intl`](../web/pub-dev/intl-0-20-3.md), which both bring | 0.20.3 | pub.dev, `1ca20c894b1717686a2319b8548763d812bc0aabdac580420a44c5178c57a867` | BSD-3-Clause |
| [Libre Franklin](../web/google-fonts/fonts-ofl-librefranklin-at-e2332cf.md) | `google/fonts` at `e2332cf862ac3145c0ee5f24f04f4c1819b2410b` | `LibreFranklin[wght].ttf`, whole, `2329f394b10ed1c71107df20fddc11e2bb1b68c1ecbb385f975b36fd64a971f8` | OFL-1.1 |
| [Material Symbols](../web/google-fonts/material-design-icons-readme-md-at-10ecc14.md), outlined | `google/material-design-icons` at `10ecc14790612ca8fd164e3f4ffe9c16fc50d5b7` | The whole font, `f7837ba8573d9a7a74931618ced8307bc81f96d49af296bf6c8052c772ed5282`. The app has [a part of it](../operator/mac-app-build.md#the-fonts) | Apache-2.0 |
| [Node.js](../operator/mac-app-build.md#nodejs) | 24.24.0 | nodejs.org, by the digests in `src/app-build/nodejs.ts` | MIT, and those of what it includes |

- **Why `material_ui`.** Flutter's own components are [deprecated in its favor](../web/flutter/migrate-to-standalone-material-ui-and-cupertino-ui-packages.md). It is the same code, by the same team. Without it, Codeman would write and test the accessibility of every field and dialog.
- **Any other package** from pub.dev is a new decision. The app's own SHA-256, in `app/lib/sha256.dart`, avoids one: it only compares digests, and is tested against known ones.
- **Permissions.** The packages and the fonts run in the window's process, which [reaches the network](../operator/mac-app.md#the-entitlements) for the broker, and sees the password as the person types it. This is why the packages are only Flutter's and Dart's own.
- **Install scripts.** None. pub.dev's packages run nothing when they are fetched, and none of these has a build hook.
- **What the tool sends.** Flutter's tool [sends usage and crash reports](../web/flutter/flutter-crash-reporting.md) unless turned off. The scripts pass `--suppress-analytics`. The app sends none.
- **The licenses** go in the app, in Flutter's list of them. No screen shows that list yet.
- **To update,** read the new version's changes, ask OSV.dev, change `app/pubspec.yaml`, run `flutter pub get`, and look at [the screens](../operator/mac-app-build.md#see-the-screens) again.
