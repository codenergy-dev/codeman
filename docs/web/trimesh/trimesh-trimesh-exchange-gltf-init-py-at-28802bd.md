---
title: "trimesh: trimesh/exchange/gltf/__init__.py at 28802bd"
url: https://github.com/mikedh/trimesh/blob/28802bd988de46663ed599de475f72f3315f5d7c/trimesh/exchange/gltf/__init__.py
created_at: 2026-12-08T21:01:06-03:00
updated_at: 2026-12-08T21:01:06-03:00
tool: docs/web/tools/github-repositories.md
---

# trimesh: trimesh/exchange/gltf/__init__.py at 28802bd

What Codeman relies on, in its own words: the file is 80 KB, larger than the repository should hold. trimesh's glTF exporter at the tag `5.2.2` (commit `28802bd988de46663ed599de475f72f3315f5d7c`), the release on PyPI on 2026-12-08.

- **License** (`LICENSE.md` at the commit): MIT, copyright Michael Dawson-Haggerty.
- **`export_glb(scene, include_normals=None, unitize_normals=True, tree_postprocessor=None, buffer_postprocessor=None, extension_webp=False, extension_draco=False)`** returns the bytes of a binary glTF 2.0 file. A bare `Trimesh` is first wrapped in a scene of its own (`export_glb`).
- **Layout** (`export_glb`): a 12-byte header (the `glTF` magic, version 2, the total length), a JSON chunk padded with spaces to 4 bytes, then one binary chunk holding every buffer; one `buffers` entry and its `bufferViews`.
- **Options** (its docstring): `include_normals` writes vertex normals; `extension_webp` writes textures as WebP (`EXT_texture_webp`); `extension_draco` compresses meshes with Draco and needs the `DracoPy` package. A mesh without texture writes no image.
- **Validation** (`export_glb`, `validate`): only when `trimesh.tol.strict` is set is the header checked against glTF's schema.
- **Imports** (the file's head): NumPy and trimesh's own modules only; no other package is needed to write GLB without Draco.
