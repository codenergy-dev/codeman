---
title: briaai/RMBG-2.0 at 6a88d6a
url: https://huggingface.co/briaai/RMBG-2.0/tree/6a88d6a65119856a743be87ec1e6bee6f08e1f93
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# briaai/RMBG-2.0 at 6a88d6a

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/briaai/RMBG-2.0/revision/6a88d6a…?blobs=true`)

- **`sha`:** `6a88d6a65119856a743be87ec1e6bee6f08e1f93`.
- **`createdAt`:** 2024-10-29. **`lastModified`:** 2026-11-16.
- **`private`:** false. **`gated`:** "auto". **`disabled`:** false.
- **`cardData.license`:** `other`, `license_name` `bria-rmbg-2.0`, `license_link` `https://creativecommons.org/licenses/by-nc/4.0/deed.en`.
- **`pipeline_tag`:** `image-segmentation`. **`library_name`:** `transformers`.
- **`safetensors`:** `total` 220,700,242 parameters (I64 497,664, F32 220,202,578). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 11 | 1,776,758,082 |
| `onnx` | 8 | 3,592,725,362 |

- **Total:** 5.37 GB (5,369,483,444 bytes).
- **License files:** none.
- **Pickled files** (`.bin`, `.pt`, `.pth`): `pytorch_model.bin`.

## Why Codeman cannot use it

- **The card (`README.md`):** "Bria AI Model weights are open source for non commercial use only"; `license_link` is CC BY-NC 4.0. Access is gated (`auto`), with a form that acknowledges non-commercial use.
- TRELLIS.2's `pipeline.json` names it as its background remover. `ZhengPeng7/BiRefNet`, the same architecture from its original authors, is `mit` on the Hub (`cardData.license`, 2026-12-08).
