---
title: wushuang98/Direct3D-S2 at 5289882
url: https://huggingface.co/wushuang98/Direct3D-S2/tree/5289882b0f22e7ba377ddd4e82bd378eb82deb89
created_at: 2026-12-08T21:26:33-03:00
updated_at: 2026-12-08T21:26:33-03:00
tool: docs/web/tools/hugging-face.md
---

# wushuang98/Direct3D-S2 at 5289882

What Codeman relies on, in its own words, from the Hub's model information at this commit, its small files (`config.json`, `direct3d-s2-v-1-1/config.yaml`) and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/wushuang98/Direct3D-S2/revision/5289882…?blobs=true`)

- **`sha`:** `5289882b0f22e7ba377ddd4e82bd378eb82deb89`.
- **`createdAt`:** 2025-05-30. **`lastModified`:** 2026-11-19 (the last commit edits `config.json` only; the weights date from 2025-05-30 and 2025-06-14).
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `mit`. No license file in the repository.
- **`pipeline_tag`:** `image-to-3d`. **`library_name`:** none; the code is [DreamTechAI/Direct3D-S2](../dreamtechai/direct3d-s2-readme-md-at-a1cf235.md).
- **`safetensors`:** none.

## Files (`siblings`, with `blobs=true`)

Two versions, each a folder with a `config.yaml` and five pickled PyTorch checkpoints (`.ckpt`):

| File, in `direct3d-s2-v-1-1/` | Bytes |
| --- | --- |
| `model_dense.ckpt` | 1,505,767,932 |
| `model_sparse_512.ckpt` | 1,094,546,234 |
| `model_sparse_1024.ckpt` | 1,094,546,938 |
| `model_refiner.ckpt` | 269,562,302 |
| `model_refiner_1024.ckpt` | 269,498,584 |

- **v1.1 total:** 4.23 GB. **Repository total:** 8.51 GB (both versions and a teaser image). v1.0 and v1.1 share the dense and refiner checkpoints (same `lfs.sha256`).
- **Pickled files:** every checkpoint. The pipeline loads each with `torch.load(..., weights_only=True)` ([`Direct3DS2Pipeline.from_pretrained`](../dreamtechai/direct3d-s2-direct3d-s2-pipeline-py-at-a1cf235.md)).

## Pipeline (`direct3d-s2-v-1-1/config.yaml`)

- Each part names a Python class by `target`: the dense VAE and DiT, two sparse SDF VAEs and DiTs (512 and 1024), two voxel refiners, all from the `direct3d_s2` package; the schedulers are diffusers' `FlowMatchEulerDiscreteScheduler`.
- The image encoder is `direct3d_s2.models.conditioner.DinoEncoder` with `model: facebookresearch/dinov2` and `version: dinov2_vitl14_reg`: DINOv2 ViT-L/14 with registers, loaded through `torch.hub` ([conditioner.py](../dreamtechai/direct3d-s2-direct3d-s2-models-conditioner-py-at-a1cf235.md)), Apache-2.0 for code and weights ([DINOv2's license](../facebookresearch/dinov2-license-at-7764ea0.md)).

## The card (`README.md`)

- **News:** v1.0 and v1.1 released on May 30, 2025; v1.1 is about twice as fast at inference.
- **Usage:** `Direct3DS2Pipeline.from_pretrained('wushuang98/Direct3D-S2', subfolder="direct3d-s2-v-1-1")`, then `pipeline(image, sdf_resolution=1024, remesh=False)["mesh"]`, a `trimesh` mesh exported with `mesh.export`.
- **License:** "Direct3D-S2 is released under the MIT License."
