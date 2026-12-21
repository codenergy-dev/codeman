---
title: ACE-Music/acestep-v15-xl-turbo-diffusers at 200ba99
url: https://huggingface.co/ACE-Music/acestep-v15-xl-turbo-diffusers/tree/200ba991ae448051e14b0183157e35c2d27c9fb0
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# ACE-Music/acestep-v15-xl-turbo-diffusers at 200ba99

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/ACE-Music/acestep-v15-xl-turbo-diffusers/revision/200ba99…?blobs=true`)

- **`sha`:** `200ba991ae448051e14b0183157e35c2d27c9fb0`.
- **`createdAt`:** 2026-04-22. **`lastModified`:** 2026-05-01.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `mit`.
- **`pipeline_tag`:** `text-to-audio`. **`library_name`:** `diffusers`.
- **`tags`** include `diffusers:AceStepPipeline`, the class in `model_index.json`.
- **`safetensors`:** `total` 4,168,897,088 parameters (BF16 4,168,897,088). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 4 | 3,846,929 |
| `condition_encoder` | 2 | 1,218,676,814 |
| `scheduler` | 1 | 484 |
| `text_encoder` | 2 | 1,191,587,770 |
| `tokenizer` | 7 | 15,883,231 |
| `transformer` | 4 | 8,337,921,274 |
| `vae` | 2 | 337,431,826 |

- **Total:** 11.11 GB (11,105,348,328 bytes).
- **License files:** none.
- **Pickled files** (`.bin`, `.pt`, `.pth`): `silence_latent.pt`.

## Pipeline (`model_index.json`)

- `_class_name` `AceStepPipeline`, written by diffusers `0.38.0.dev0`: transformer `AceStepTransformer1DModel`, VAE `AutoencoderOobleck`, condition encoder `AceStepConditionEncoder` (from the pipeline's own module), text encoder `transformers` `Qwen3Model`, tokenizer `Qwen2TokenizerFast`, scheduler `FlowMatchEulerDiscreteScheduler`.
- `cardData.base_model` `ACE-Step/acestep-v15-xl-turbo`, the original checkpoint in ACE-Step's own format.
- `silence_latent.pt` is a pickled PyTorch file.

## Use

- Diffusers documents this repository as the guidance-distilled (`turbo`) variant of ACE-Step 1.5, run with `AceStepPipeline`: see [ACE-Step 1.5](../diffusers/ace-step-1-5.md). Music with lyrics, stereo 48 kHz, 10 seconds to 10 minutes.
- **License:** `cardData.license` `mit`; no `LICENSE` file in the repository.
