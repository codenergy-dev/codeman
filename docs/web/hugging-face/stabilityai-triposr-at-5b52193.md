---
title: stabilityai/TripoSR at 5b52193
url: https://huggingface.co/stabilityai/TripoSR/tree/5b521936b01fbe1890f6f9baed0254ab6351c04a
created_at: 2026-12-08T21:26:33-03:00
updated_at: 2026-12-08T21:26:33-03:00
tool: docs/web/tools/hugging-face.md
---

# stabilityai/TripoSR at 5b52193

What Codeman relies on, in its own words, from the Hub's model information at this commit, its small files (`config.yaml`) and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/stabilityai/TripoSR/revision/5b52193…?blobs=true`)

- **`sha`:** `5b521936b01fbe1890f6f9baed0254ab6351c04a`.
- **`createdAt`:** 2024-02-29. **`lastModified`:** 2024-08-09.
- **`private`:** false. **`gated`:** false. The card declares `extra_gated_fields` (name, email, country, organization), but the repository is not gated.
- **`cardData.license`:** `mit`. No license file in the repository.
- **`pipeline_tag`:** `image-to-3d`. **`library_name`:** none; the code is [VAST-AI-Research/TripoSR](../vast-ai-research/triposr-readme-md-at-107cefd.md).
- **`safetensors`:** none.

## Files (`siblings`, with `blobs=true`)

| File | Bytes |
| --- | --- |
| `model.ckpt` | 1,677,246,742 (`lfs.sha256` `429e2c6b…`) |
| `config.yaml` | 987 |
| `figures/*.mp4`, `README.md`, `.gitattributes` | 2,577,798 |

- **Pickled files:** `model.ckpt`, the only weights: every module's weights, the image encoder's included.

## Model (`config.yaml`)

- **Image encoder:** `tsr.models.tokenizers.image.DINOSingleImageTokenizer` with `pretrained_model_name_or_path: "facebook/dino-vitb16"`. The code fetches only that model's `config.json` from the Hub, and builds an empty `ViTModel` that `model.ckpt` fills.
- **Backbone, decoder:** a 16-layer `Transformer1D` over a triplane, and a NeRF MLP; the mesh comes from marching cubes on its density ([isosurface.py](../vast-ai-research/triposr-tsr-models-isosurface-py-at-107cefd.md)).

## The card (`README.md`)

- **Developed by** Stability AI and Tripo AI; feed-forward 3D reconstruction from one image, following LRM.
- **License:** MIT.
- **Training data:** renders of a curated subset of Objaverse, "available under the CC-BY license".
- **Misuse:** the card asks not to create content people would find disturbing or offensive; a request, not a license term.
