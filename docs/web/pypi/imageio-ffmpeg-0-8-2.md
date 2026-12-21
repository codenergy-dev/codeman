---
title: imageio-ffmpeg 0.8.2
url: https://pypi.org/project/imageio-ffmpeg/0.8.2/
created_at: 2026-12-08T21:11:55-03:00
updated_at: 2026-12-08T21:11:55-03:00
tool: docs/web/tools/pypi.md
---

# imageio-ffmpeg 0.8.2

What Codeman relies on, in its own words, from PyPI's JSON API (`/pypi/imageio-ffmpeg/0.8.2/json`) and Integrity API. The metadata is the maintainers' word.

- **The wheel for Linux x86_64 and CPython 3.12** (`urls`): `imageio_ffmpeg-0.8.2-py3-none-manylinux_2_28_x86_64.whl`, 67,998,765 bytes, SHA-256 `4749aa8d7c46c0c194373e97d0dba0b8cee66cd1c4fcea84a91ac37d46f79dc1`, uploaded 2026-11-27T09:42:25Z. An sdist too.
- **Python** (`requires_python`): `>=3.10`.
- **License** (`license`): BSD-2-Clause.
- **Owners** (`ownership.roles`): `Almar`, `FirefoxMetzger`.
- **Dependencies** (`requires_dist`, without extras): none.
- **Advisories** (`vulnerabilities`): none.
- **Provenance** (Integrity API, `/integrity/imageio-ffmpeg/0.8.2/<wheel>/provenance`): answers 200, so the wheel has a PEP 740 attestation.
- **The bundled program** (`imageio_ffmpeg/binaries/ffmpeg-linux-x86_64-v9.0.2`): a static FFmpeg whose build configuration, read with `strings` on 2026-12-08, includes `--enable-gpl` and `--enable-version3`, so it is GPL-3.0; it enables `libx264`, `libx265`, `libopenh264`, `libopus` and `libmp3lame` among many others. The binary is not built by the project: `binaries/README.md` says a release script downloads it.
- The package has no dependencies, and its own license, BSD-2-Clause, covers its Python code only. Diffusers' `export_to_video` uses it through `imageio`.
