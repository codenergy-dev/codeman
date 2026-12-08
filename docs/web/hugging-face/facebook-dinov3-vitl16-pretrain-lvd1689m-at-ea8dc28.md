---
title: facebook/dinov3-vitl16-pretrain-lvd1689m at ea8dc28
url: https://huggingface.co/facebook/dinov3-vitl16-pretrain-lvd1689m/tree/ea8dc2863c51be0a264bab82070e3e8836b02d51
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# facebook/dinov3-vitl16-pretrain-lvd1689m at ea8dc28

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/facebook/dinov3-vitl16-pretrain-lvd1689m/revision/ea8dc28…?blobs=true`)

- **`sha`:** `ea8dc2863c51be0a264bab82070e3e8836b02d51`.
- **`createdAt`:** 2025-08-06. **`lastModified`:** 2025-08-19.
- **`private`:** false. **`gated`:** "manual". **`disabled`:** false.
- **`cardData.license`:** `other`, `license_name` `dinov3-license`, `license_link` `https://ai.meta.com/resources/models-and-libraries/dinov3-license`.
- **`pipeline_tag`:** `image-feature-extraction`. **`library_name`:** `transformers`.
- **`safetensors`:** `total` 303,129,600 parameters (F32 303,129,600). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 6 | 1,212,584,680 |

- **Total:** 1.21 GB (1,212,584,680 bytes).
- **License files:** `LICENSE.md` (7,503 bytes).
- **Pickled files** (`.bin`, `.pt`, `.pth`): none; weights are safetensors only.

## Why it matters

- **The card (`README.md`):** `license_name` `dinov3-license`, the "DINOv3 License" on Meta's site; access is gated by hand (`gated` `manual`), with a form whose data Meta collects. A custom license, not MIT or Apache-2.0; its terms were not read here.
- TRELLIS.2 conditions its generation on this encoder's features (`pipeline.json`, `image_cond_model`), so it cannot be swapped for another encoder. `facebook/dinov2-large`, which VecShape names in its `model_index.json`, is `apache-2.0` (`cardData.license`, 2026-12-08); TripoSG ships its own `Dinov2Model` weights under its MIT card.
