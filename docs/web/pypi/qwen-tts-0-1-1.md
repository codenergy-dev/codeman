---
title: qwen-tts 0.1.1
url: https://pypi.org/project/qwen-tts/0.1.1/
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T21:12:42-03:00
tool: docs/web/tools/pypi.md
---

# qwen-tts 0.1.1

What Codeman relies on, in its own words, from PyPI's JSON API (`/pypi/qwen-tts/0.1.1/json`) and Integrity API. The metadata is the maintainers' word.

- **Files** (`urls`): `qwen_tts-0.1.1-py3-none-any.whl`, 113,529 bytes, SHA-256 `11a290d8dabc7ef91a90c54478c8ab19b3edb1d85c0882313721892bdc4af15d`, uploaded 2026-02-06T04:10:51Z; and an sdist. The latest release on 2026-12-08.
- **Python** (`requires_python`): `>=3.9`.
- **License** (`license`): Apache-2.0. Author: "Alibaba Qwen Team". Project URLs: `github.com/Qwen/Qwen3-TTS`.
- **Dependencies** (`requires_dist`): `transformers==4.57.3`, `accelerate==1.12.0`, `gradio`, `librosa`, `torchaudio`, `soundfile`, `sox`, `onnxruntime`, `einops`. PyTorch comes through `torchaudio`. The exact `transformers` pin conflicts with `vllm-omni` 0.34.0's `transformers>=5.16.1`, so the two cannot share one environment.
- **Advisories** (`vulnerabilities`): none.
- **Provenance** (Integrity API): answers 404; no attestation.
- **Owners** (`ownership.roles`, read 2026-12-08): one, `bakerbunker`.
- **What the wheel imports** (its modules, read 2026-12-08): `transformers`, `torch`, `librosa`, `soundfile`, `torchaudio`, `huggingface_hub` and `einops` in the library; `onnxruntime` and `sox` only in the 25 Hz tokenizer (`core/tokenizer_25hz/`); `gradio` only in `cli/demo.py`. The 12 Hz models use `core/tokenizer_12hz/`.
- **Its exact pins carry advisories** (OSV.dev, 2026-12-08): [transformers 4.57.3](transformers-4-57-3.md) has four of high severity, fixed only in 5.x; [accelerate 1.12.0](accelerate-1-12-0.md) one moderate. Through `gradio`, whose 6.17.3 requires `pillow<13.0`, the tree gets Pillow 12.3.0, with 62 OSV records (5 critical, 24 high), all fixed in 13.0.0.
