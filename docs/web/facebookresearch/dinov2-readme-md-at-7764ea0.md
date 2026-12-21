---
title: "dinov2: README.md at 7764ea0"
url: https://github.com/facebookresearch/dinov2/blob/7764ea0f912e53c92e82eb78a2a1631e92725fc8/README.md
created_at: 2026-12-08T21:26:33-03:00
updated_at: 2026-12-08T21:26:33-03:00
tool: docs/web/tools/github-repositories.md
---

# dinov2: README.md at 7764ea0

What Codeman relies on, in its own words. The file is Apache-2.0, like the repository ([LICENSE](dinov2-license-at-7764ea0.md)), but over 30 KB.

- **License** (section "License"): "DINOv2 code and model weights are released under the Apache License 2.0."
- **Who loads it:** Direct3D-S2's `DinoEncoder` calls `torch.hub.load("facebookresearch/dinov2", "dinov2_vitl14_reg", pretrained=True)` ([conditioner.py](../dreamtechai/direct3d-s2-direct3d-s2-models-conditioner-py-at-a1cf235.md)): `torch.hub` downloads the repository's default branch and runs its `hubconf.py`, then the weights, at load time. The Hub has a `transformers` release of DINOv2 ViT-L with registers, `facebook/dinov2-with-registers-large`, whose `cardData.license` is `apache-2.0`.
