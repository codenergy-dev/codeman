---
title: optimum-intel-internal-testing/tiny-random-flux.2-klein at 98b78e8
url: https://huggingface.co/optimum-intel-internal-testing/tiny-random-flux.2-klein/tree/98b78e86129b69eb3c94031f66298b759433a398
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# optimum-intel-internal-testing/tiny-random-flux.2-klein at 98b78e8

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/optimum-intel-internal-testing/tiny-random-flux.2-klein/revision/98b78e8…?blobs=true`)

- **`sha`:** `98b78e86129b69eb3c94031f66298b759433a398`.
- **`createdAt`:** 2026-06-22. **`lastModified`:** 2026-06-30.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `apache-2.0`.
- **`pipeline_tag`:** `image-to-image`. **`library_name`:** `diffusers`.
- **`tags`** include `diffusers:Flux2KleinPipeline`, the class in `model_index.json`.
- **`safetensors`:** `total` 432,320 parameters (F32 432,320). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 3 | 2,037 |
| `scheduler` | 1 | 481 |
| `text_encoder` | 3 | 1,202,938 |
| `tokenizer` | 2 | 27,580 |
| `transformer` | 2 | 1,735,061 |
| `vae` | 2 | 1,608,157 |
| `vae_decoder` | 1 | 3,147 |
| `vae_encoder` | 1 | 760 |

- **Total:** 0.00 GB (4,580,161 bytes).
- **License files:** none.
- **Pickled files** (`.bin`, `.pt`, `.pth`): none; weights are safetensors only.

## Pipeline (`model_index.json`)

- `_class_name` `Flux2KleinPipeline`, written by diffusers `0.37.1`, `is_distilled` true, with the same component classes as `black-forest-labs/FLUX.2-klein-4B`: `Flux2Transformer2DModel`, `AutoencoderKLFlux2`, `Qwen3ForCausalLM`, `Qwen2TokenizerFast`. So the same `Flux2KleinPipeline` code loads it.
- Its weights are tiny and random, 4.6 MB in all. A test fixture of the OpenVINO integration (`optimum-intel`) team.
- **License:** `cardData.license` `apache-2.0`; no `LICENSE` file.
