---
title: black-forest-labs/flux-3-image-klein at 3b767ff
url: https://huggingface.co/black-forest-labs/flux-3-image-klein/tree/3b767ff9b5261d71645e2ec49d87d298d955238d
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# black-forest-labs/flux-3-image-klein at 3b767ff

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/black-forest-labs/flux-3-image-klein/revision/3b767ff…?blobs=true`)

- **`sha`:** `3b767ff9b5261d71645e2ec49d87d298d955238d`.
- **`createdAt`:** 2026-10-13. **`lastModified`:** 2026-11-19.
- **`private`:** false. **`gated`:** "auto". **`disabled`:** false.
- **`cardData.license`:** `other`, `license_name` `flux-kommunity-license`, `license_link` `LICENSE.md`.
- **`pipeline_tag`:** `image-to-image`. **`library_name`:** `diffusers`.
- **`safetensors`:** `total` 5,548,681,984 parameters (BF16 5,548,681,984). The Hub does not say which files it counts; compare with the sizes below.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 11 | 11,443,268,995 |
| `assets` | 3 | 4,784,856 |
| `text_encoder` | 14 | 8,887,302,570 |
| `transformer` | 4 | 11,097,445,803 |
| `vae` | 2 | 336,214,364 |
| `variants` | 8 | 11,548,635,017 |

- **Total:** 43.32 GB (43,317,651,605 bytes).
- **License files:** `LICENSE.md` (19,593 bytes), `NOTICE.md` (330 bytes), `text_encoder/LICENSE` (11,357 bytes).
- **Pickled files** (`.bin`, `.pt`, `.pth`): none; weights are safetensors only.

## Why Codeman cannot use it

- **`LICENSE.md`:** the "FLUX Kommunity License v.1.0". Use is for non-commercial purposes, except that a "Qualifying User", one whose gross annualized revenue with affiliates is under US$5,000,000, may use outputs commercially (sections 1.e and 2.a). Other commercial use needs a license from the company (section 2.b). A revenue cap, so not permissive.
- Unlike `FLUX.2-klein-4B`, which is Apache-2.0.
