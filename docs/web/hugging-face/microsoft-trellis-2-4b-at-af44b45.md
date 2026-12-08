---
title: microsoft/TRELLIS.2-4B at af44b45
url: https://huggingface.co/microsoft/TRELLIS.2-4B/tree/af44b45f2e35a493886929c6d786e563ec68364d
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# microsoft/TRELLIS.2-4B at af44b45

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/microsoft/TRELLIS.2-4B/revision/af44b45…?blobs=true`)

- **`sha`:** `af44b45f2e35a493886929c6d786e563ec68364d`.
- **`createdAt`:** 2025-12-01. **`lastModified`:** 2025-12-27.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `mit`.
- **`pipeline_tag`:** `image-to-3d`. **`library_name`:** `trellis2`.
- **`safetensors`:** absent: the Hub reports no parameter count.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 4 | 15,087 |
| `ckpts` | 18 | 16,237,469,957 |

- **Total:** 16.24 GB (16,237,485,044 bytes).
- **License files:** none.
- **Pickled files** (`.bin`, `.pt`, `.pth`): none; weights are safetensors only.

## Pipeline (`pipeline.json`)

- `models`: eight checkpoints in `ckpts/` (sparse structure flow, shape and texture flows at 512 and 1024, their decoders), plus `sparse_structure_decoder` taken from another repository, `microsoft/TRELLIS-image-large`.
- `image_cond_model`: `DinoV3FeatureExtractor` with `facebook/dinov3-vitl16-pretrain-lvd1689m` — see [its page](facebook-dinov3-vitl16-pretrain-lvd1689m-at-ea8dc28.md): a custom Meta license, gated by hand.
- `rembg_model`: `BiRefNet` with `briaai/RMBG-2.0` — see [its page](briaai-rmbg-2-0-at-6a88d6a.md): non-commercial (CC BY-NC 4.0).

## The card (`README.md`)

- **What it does** (model details): image to 3D; a 4-billion-parameter flow-matching transformer; output a mesh with PBR materials, at a voxel resolution of 512³ to 1536³.
- **Time** ("Inference Speed", H100): about 3 s at 512³, 17 s at 1024³, 60 s at 1536³.
- **Requirements:** Linux only; "an NVIDIA GPU with at least 24GB of memory"; the CUDA Toolkit to compile packages (12.4 recommended); Python 3.8 or higher. Verified on A100 and H100.
- **Usage:** `Trellis2ImageTo3DPipeline.from_pretrained("microsoft/TRELLIS.2-4B")` from the `trellis2` package of the GitHub repository, then `o_voxel.postprocess.to_glb(...)` to write a GLB. No PyPI package.
- **License:** `cardData.license` `mit`; no `LICENSE` file in this repository. The native extensions its GLB export imports are not all MIT: see [TRELLIS.2's setup script](../microsoft/trellis-2-setup-sh-at-75fbf01.md) and [nvdiffrast's license](../nvlabs/nvdiffrast-license-txt-at-253ac4f.md).
