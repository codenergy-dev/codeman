---
title: "nvdiffrast: LICENSE.txt at 253ac4f"
url: https://github.com/NVlabs/nvdiffrast/blob/253ac4fcea7de5f396371124af597e6cc957bfae/LICENSE.txt
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/github-repositories.md
---

# nvdiffrast: LICENSE.txt at 253ac4f

What Codeman relies on, in its own words. NVIDIA's differentiable rasterizer, at commit `253ac4f`, the tag `v0.4.0` that [TRELLIS.2's setup script](../microsoft/trellis-2-setup-sh-at-75fbf01.md) clones. The license is not one that allows copying the file here; GitHub's API reports it as `NOASSERTION`.

- **Name** (heading): "Nvidia Source Code License (1-Way Commercial)", copyright 2020 NVIDIA.
- **Use limitation** (section 3.3): the work and its derivatives "only may be used or intended for use non-commercially", which means "for research or evaluation purposes only"; NVIDIA and its affiliates may use them commercially. So it is not permissive.
- **Derivative works** (section 1): works that "merely link (or bind by name) to the interfaces of" the work are not derivatives; using it is still limited by section 3.3.
- **Who imports it:** TRELLIS.2's GLB export, `o_voxel.postprocess.to_glb`, imports `nvdiffrast.torch` and rasterizes with it ([postprocess.py](../microsoft/trellis-2-o-voxel-o-voxel-postprocess-py-at-75fbf01.md)).
