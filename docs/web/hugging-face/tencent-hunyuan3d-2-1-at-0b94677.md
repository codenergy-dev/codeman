---
title: tencent/Hunyuan3D-2.1 at 0b94677
url: https://huggingface.co/tencent/Hunyuan3D-2.1/tree/0b94677654c57bb9a6b6845cd7b704ccf551d327
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# tencent/Hunyuan3D-2.1 at 0b94677

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/tencent/Hunyuan3D-2.1/revision/0b94677…?blobs=true`)

- **`sha`:** `0b94677654c57bb9a6b6845cd7b704ccf551d327`.
- **`createdAt`:** 2025-06-13. **`lastModified`:** 2025-10-17.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `other`, `license_name` `tencent-hunyuan-community`, `license_link` `https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1/blob/main/LICENSE`.
- **`pipeline_tag`:** `image-to-3d`. **`library_name`:** `hunyuan3d-2`.
- **`safetensors`:** absent: the Hub reports no parameter count.

## Files (`siblings`, with `blobs=true`)

| Folder | Files | Bytes |
| --- | --- | --- |
| `(root)` | 5 | 41,566 |
| `hunyuan3d-dit-v2-1` | 2 | 7,366,391,846 |
| `hunyuan3d-paintpbr-v2-1` | 19 | 6,887,587,640 |
| `hunyuan3d-vae-v2-1` | 2 | 655,648,561 |
| `hy3dpaint` | 2 | 13,662 |

- **Total:** 14.91 GB (14,909,683,275 bytes).
- **License files:** `LICENSE` (17,915 bytes), `Notice.txt` (16,644 bytes).
- **Pickled files** (`.bin`, `.pt`, `.pth`): `hunyuan3d-dit-v2-1/model.fp16.ckpt`, `hunyuan3d-paintpbr-v2-1/text_encoder/pytorch_model.bin`, `hunyuan3d-paintpbr-v2-1/unet/diffusion_pytorch_model.bin`, `hunyuan3d-paintpbr-v2-1/vae/diffusion_pytorch_model.bin`, `hunyuan3d-vae-v2-1/model.fp16.ckpt`.

## Why Codeman cannot use it

- **`LICENSE`:** the Tencent Hunyuan community license for Hunyuan3D 2.1. Its "Territory" excludes the European Union, the United Kingdom and South Korea (section 1.l), and use, distribution and display of outputs outside it are unlicensed (section 5.c). A territory exclusion, so not permissive.
- The same terms reach code derived from Tencent's 3D work: VecShape, an MIT image-to-mesh model of 2026-11, declares `MIT AND LicenseRef-Tencent-Hunyuan-FlashVDM` in its `setup.py`, with the FlashVDM community license and its territory in its `NOTICE` ([its setup.py](../dreamtechai/vecshape-setup-py-at-d92b1cb.md)).
