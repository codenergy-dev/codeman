---
title: black-forest-labs/FLUX.2-klein-4B at e7b7dc2
url: https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/tree/e7b7dc27f91deacad38e78976d1f2b499d76a294
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# black-forest-labs/FLUX.2-klein-4B at e7b7dc2

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/black-forest-labs/FLUX.2-klein-4B/revision/e7b7dc2…?blobs=true`)

- **`sha`:** `e7b7dc27f91deacad38e78976d1f2b499d76a294`.
- **`createdAt`:** 2026-01-14. **`lastModified`:** 2026-02-24.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `apache-2.0`.
- **`pipeline_tag`:** `image-to-image`. **`library_name`:** `diffusers`.
- **`tags`** include `diffusers:Flux2KleinPipeline`, the class in `model_index.json`.
- **`safetensors`:** `total` 3,875,544,576 parameters (BF16 3,875,544,576). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 8 | 7,759,876,148 |
| `scheduler` | 1 | 486 |
| `text_encoder` | 5 | 8,045,016,597 |
| `tokenizer` | 7 | 15,882,232 |
| `transformer` | 2 | 7,751,110,285 |
| `vae` | 2 | 168,121,699 |

- **Total:** 23.74 GB (23,740,007,447 bytes).
- **License files:** `LICENSE.md` (9,584 bytes).
- **Pickled files** (`.bin`, `.pt`, `.pth`): none; weights are safetensors only.

## Pipeline (`model_index.json`)

- `_class_name` `Flux2KleinPipeline`, written by diffusers `0.37.0.dev0`, `is_distilled` true: transformer `Flux2Transformer2DModel` (`transformer/config.json`: 5 double and 20 single blocks, `guidance_embeds` false), VAE `AutoencoderKLFlux2`, text encoder `transformers` `Qwen3ForCausalLM`, tokenizer `Qwen2TokenizerFast`.
- The root also holds a single-file checkpoint of 7.76 GB (tag `diffusion-single-file`) for ComfyUI-style loaders, beside the diffusers folders; a diffusers load needs only the folders, about 16 GB.

## The card (`README.md`)

- **What it does** (introduction, key features): 4 billion parameters; text to image and image editing with several reference images, in one model; generation "in as low as under a second".
- **Memory** (key features, hardware): "~13GB VRAM"; "RTX 3090/4070 and above".
- **Usage** ("Using with Diffusers"): `Flux2KleinPipeline.from_pretrained(..., torch_dtype=torch.bfloat16)`, `pipe.enable_model_cpu_offload()`, 1024×1024, `guidance_scale=1.0`, `num_inference_steps=4`. Diffusers from source at the time of writing.
- **License** (license section, `LICENSE.md`): Apache-2.0, stated for commercial use. The card's "Out-of-Scope Use" list says it does not restrict the license. The card contrasts this with the 9B [klein] models, under a non-commercial license.
- **Filters** (responsible AI section, item 5): the publisher encourages deployers of the 4B models to filter inputs and outputs; it does not require it.

## License (`LICENSE.md`)

- The Apache License, Version 2.0.
