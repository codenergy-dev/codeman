---
title: "vllm/vllm-omni:v0.34.0"
url: https://hub.docker.com/r/vllm/vllm-omni/tags?name=v0.34.0
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/docker-hub.md
---

# vllm/vllm-omni:v0.34.0

What the repository relies on, in its own words, from Docker Hub's tag API and the image's configuration in the registry (see the tool). Sizes are compressed, as pulled.

## Tag

| Tag | Index digest | linux/amd64 manifest | linux/amd64 size |
| --- | --- | --- | --- |
| `v0.34.0` | `sha256:9ebe23bf849e2cc2c0d474db6fbb964ca81ba0cee912b8c21b4bd38b5d1c0791` | `sha256:29d77930a3664fd626c3def37ed2f296be71a1d2b8676ac5421e2f78a3f4805a` | 12.2 GB (12,216,973,962 bytes), 52 layers |

- `tag_last_pushed`: 2026-11-24T10:18:40Z. The linux/arm64 image is 14.5 GB. `latest` points to the same index. Newer at the time of recording: daily `nightly-<commit>` tags, about 12.2 GB each.

## Configuration of the linux/amd64 image

- **Base:** `vllm/vllm-openai:v0.34.0` (environment `VLLM_IMAGE_TAG`, label `ai.vllm.image.tag`), on NVIDIA's CUDA 13.0.2 image (`CUDA_VERSION`; `NVIDIA_REQUIRE_CUDA` `cuda>=13.0`). Created 2026-11-24.
- **Entry point:** reset to `[]` by the last step; no command. A container needs one, such as `vllm serve <model> --omni`. No `User` (root). Working directory `/app`.
- **Its own steps** (history): vLLM-Omni's sources copied to `/app/vllm-omni` and installed with `uv pip` at version 0.34.0; a pinned cuDNN installed with `uv pip install --target /opt/vllm-omni-cudnn --no-deps --only-binary` and preloaded (`LD_PRELOAD`); checks that the installed vLLM is 0.34.0 at its build commit; `/usr/bin/python` linked to `python3`.
- **Labels:** inherited from the vLLM image: `org.opencontainers.image.source` is `https://github.com/vllm-project/vllm`, `org.opencontainers.image.revision` `62d4bc3c7e33b1b6c906e233e6af2d3506c482ca`. None names vLLM-Omni.
