---
title: "scikit-image: src/skimage/measure/_marching_cubes_lewiner.py at ee0a7a3"
url: https://github.com/scikit-image/scikit-image/blob/ee0a7a3ebd9ac8c2602f40e55bc015a3c8a81ae8/src/skimage/measure/_marching_cubes_lewiner.py
created_at: 2026-12-08T21:01:06-03:00
updated_at: 2026-12-08T21:01:06-03:00
tool: docs/web/tools/github-repositories.md
---

# scikit-image: src/skimage/measure/_marching_cubes_lewiner.py at ee0a7a3

What Codeman relies on, in its own words: `skimage.measure.marching_cubes` at `v0.26.0` (commit `ee0a7a3ebd9ac8c2602f40e55bc015a3c8a81ae8`), the release on PyPI on 2026-12-08. Its license, BSD-3-Clause, asks that copies keep its notice, which this file does not carry, so it is not copied.

- **License** (`LICENSE.txt` at the commit): "Files: *" are BSD-3-Clause, copyright the scikit-image team; the exceptions it lists (BSD-2-Clause, MIT) do not include the marching cubes files. GitHub reports `NOASSERTION` because the file lists several licenses.
- **Signature** (`marching_cubes`): `marching_cubes(volume, level=None, *, spacing=(1.0, 1.0, 1.0), gradient_direction='descent', step_size=1, allow_degenerate=True, method='lewiner', mask=None)`.
- **Input** (its docstring, `_marching_cubes_lewiner`): a 3D NumPy array of at least 2×2×2, converted to `float32`; `level` must lie within the volume's range, or defaults to the midpoint of its minimum and maximum; `step_size` is at least 1, coarser and faster as it grows; `mask` limits the work to `True` voxels.
- **Output** (its docstring): `verts` (V, 3) in the volume's index order, scaled by `spacing`; `faces` (F, 3), triangles indexing `verts`; `normals` (V, 3); `values` (V,). With `allow_degenerate` true, zero-area triangles and duplicate vertices may remain.
- **Method** (its notes): Lewiner et al.'s algorithm, topologically correct, written in Cython (`_marching_cubes_lewiner_cy.pyx`) from Lewiner's C++; `method='lorensen'` selects the classic one. It runs on the CPU only.
