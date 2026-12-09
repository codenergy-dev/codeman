---
title: "torchmcubes: LICENSE at a9ac95a"
url: https://github.com/tatsy/torchmcubes/blob/a9ac95aa329957ba646e7bb057f825f5dfa77f38/LICENSE
created_at: 2026-12-08T21:26:33-03:00
updated_at: 2026-12-08T21:26:33-03:00
tool: docs/web/tools/github-repositories.md
---

# torchmcubes: LICENSE at a9ac95a

What Codeman relies on, in its own words. The marching cubes in C++ and CUDA that [TripoSR's requirements](../vast-ai-research/triposr-requirements-txt-at-107cefd.md) install from GitHub, without a version (`git+https://github.com/tatsy/torchmcubes.git`). It is not on PyPI.

- **Which license** (its first line): "Mozilla Public License Version 2.0". GitHub's API reports `MPL-2.0`.
- **What it means for a user:** file-level copyleft (sections 3.1 and 3.2): modified files of the library must stay under MPL-2.0 and their source be available when distributed; a larger work that only uses it may be under any license (section 3.3). Neither non-commercial nor territorial; not one of the licenses the generators accept, MIT, Apache-2.0 or BSD.
- **Who imports it:** `tsr/models/isosurface.py`, `MarchingCubeHelper`, at the top of the module ([isosurface.py](../vast-ai-research/triposr-tsr-models-isosurface-py-at-107cefd.md)). The helper only calls `marching_cubes(level, 0.0)` and rescales the vertices, so `skimage.measure.marching_cubes` ([scikit-image](../scikit-image/scikit-image-src-skimage-measure-marching-cubes-lewiner-py-at-ee0a7a3.md)) can replace it.
