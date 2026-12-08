---
title: "x/z-image-turbo:latest"
url: https://ollama.com/x/z-image-turbo
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/ollama.md
---

# x/z-image-turbo:latest

What Codeman relies on, in its own words, from the model's manifest in Ollama's registry and its small layers (see the tool). The weights were not downloaded. The namespace `x` is not `library`; Ollama's documentation index (`llms.txt`, 2026-12-08) has no page on image generation.

## Manifest (`registry.ollama.ai/v2/x/z-image-turbo/manifests/latest`)

- **Digest** (SHA-256 of the manifest's bytes): `77b78ce4e88354eaca908f96069046975e1039be6718fbcf0626b36c70abf138`.
- **Layers:** 2,220 in all, 12,773,500,616 bytes: `application/vnd.ollama.image.tensor` layers and 9 `application/vnd.ollama.image.json` layers. No `application/vnd.ollama.image.license` layer.

## Configuration (`config` blob)

- `model_format` `safetensors`, `requires` `0.14.0`, `capabilities` `["image"]`: `/api/show` reports the capability `image`, which `types/model/capability.go` names `CapabilityImage` ([capability.go](types-model-capability-go-at-v0-40-10.md)).
- `x/flux2-klein:latest` has the same configuration blob (`sha256:c86d0812…`), so the same capability.

## The model (JSON layers)

- A pipeline description: `architecture` `ZImagePipeline`, `parameter_count` 10,261,196,515, `quantization` `FP8`, with diffusers' and transformers' component classes (`ZImageTransformer2DModel`, `AutoencoderKL`, `Qwen3Model`, `Qwen2Tokenizer`) and the scheduler's configuration from diffusers `0.36.0.dev0`.
- Whether Ollama runs these models on Linux with CUDA, as a pod would, is not documented in what was read here.
