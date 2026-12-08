---
title: "diso: LICENSE at 9792ad9"
url: https://github.com/SarahWeiii/diso/blob/9792ad928ccb09bdec938779651ee03e395758a6/LICENSE
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/github-repositories.md
---

# diso: LICENSE at 9792ad9

What Codeman relies on, in its own words. `diso`, the "Differentiable Iso-Surface Extraction Package", which [TripoSG's requirements](../vast-ai-research/triposg-requirements-txt-at-fc5c409.md) install.

- **License** (the file's only paragraph): © 2023 Xinyue Wei, licensed under CC BY-NC 4.0, a non-commercial license. PyPI's metadata for `diso` 0.1.4 (`info.license`, 2026-12-08) says the same.
- **Who imports it:** `triposg/inference_utils.py` imports `DiffDMC` from it at module load, and `flash_extract_geometry`, the path TripoSG's pipeline takes by default (`use_flash_decoder=True`), runs it ([inference_utils.py](../vast-ai-research/triposg-triposg-inference-utils-py-at-fc5c409.md)).
