---
title: voxcpm 2.0.3
url: https://pypi.org/project/voxcpm/2.0.3/
created_at: 2026-12-09T00:43:02-03:00
updated_at: 2026-12-09T00:43:02-03:00
tool: docs/web/tools/pypi.md
---

# voxcpm 2.0.3

What Codeman relies on, in its own words, from PyPI's JSON API (`/pypi/voxcpm/2.0.3/json`) and Integrity API. The metadata is the maintainers' word.

- **Files** (`urls`): `voxcpm-2.0.3-py3-none-any.whl`, 88,270 bytes, SHA-256 `24da58a30d094a9e9a7ead450ae9cffda0d31eaeba620b61ad99179dd87e486b`, uploaded 2026-05-11T12:00:04Z; and an sdist. The latest release on 2026-12-09; the repository's tag `2.0.3` is commit `19b6bf7`, and the wheel's modules are byte-identical to that commit's `src/voxcpm/` files that Codeman read.
- **Python** (`requires_python`): `>=3.10`.
- **License** (`license_expression`): Apache-2.0. Author and maintainer: "OpenBMB". Project URLs: `github.com/OpenBMB/VoxCPM`.
- **Dependencies** (`requires_dist`): `torch>=2.5.0`, `torchaudio>=2.5.0`, `torchcodec`, `transformers>=4.36.2`, `einops`, `gradio>=6,<7`, `inflect`, `addict`, `wetext`, `modelscope>=1.22.0`, `datasets>=3,<4`, `huggingface-hub`, `pydantic`, `tqdm`, `simplejson`, `sortedcontainers`, `soundfile`, `librosa`, `matplotlib`, `funasr`, `spaces`, `argbind`, `safetensors`. No upper bound on `transformers` or `torch`.
- **Advisories** (`vulnerabilities`): none.
- **Provenance** (Integrity API): one attestation, published by GitHub Actions, repository `OpenBMB/VoxCPM`, workflow `publish-to-pypi.yml`.
- **Owners** (`ownership.roles`, read 2026-12-09): one, `a710128`.
- **What the wheel imports** (its modules, read 2026-12-09): for inference, `torch`, `torchaudio` (imported by `model/voxcpm.py`), `transformers` (`LlamaTokenizerFast` and `PreTrainedTokenizer` only), `huggingface_hub` (`snapshot_download`), `numpy`, `einops`, `pydantic`, `safetensors`, `tqdm` and `librosa`. `modelscope` only in `zipenhancer.py`, the optional denoiser; `wetext`, `inflect` and `regex` only in `utils/text_normalize.py`, loaded when `normalize=True`; `argbind` and `datasets` only in `training/`; `gradio`, `funasr`, `spaces`, `matplotlib`, `torchcodec`, `addict`, `simplejson` and `sortedcontainers` in none of the wheel's modules.
- **Its declared tree** (resolved 2026-12-09 with `transformers==5.24.1`, `accelerate==1.16.0` and `torch==2.15.0`): 169 packages; `argbind`, `antlr4-python3-runtime`, `jieba`, `oss2` and `crcmod` only as sdists, which run their build scripts on install; and `datasets` 3.6.0 with [a moderate advisory](../osv/hugging-face-datasets-folder-based-builders-allow-path-traversal-through-file-na.md), which pins `fsspec` 2025.3.0 with [a high one](../osv/fsspec-server-side-template-injection-in-referencefilesystem-leads-to-remote-cod.md).
