---
title: omnivoice 0.2.1
url: https://pypi.org/project/omnivoice/0.2.1/
created_at: 2026-12-09T00:43:02-03:00
updated_at: 2026-12-09T00:43:02-03:00
tool: docs/web/tools/pypi.md
---

# omnivoice 0.2.1

What Codeman relies on, in its own words, from PyPI's JSON API (`/pypi/omnivoice/0.2.1/json`) and Integrity API. The metadata is the maintainers' word.

- **Files** (`urls`): `omnivoice-0.2.1-py3-none-any.whl`, 168,460 bytes, SHA-256 `23f113ef51116a16308b55c4c2ac9c08efca7dfb594802f5c8adfb7523313ccc`, uploaded 2026-07-16T04:48:03Z; and an sdist. The latest release on 2026-12-09; the repository's tag `0.2.1` is commit `5ba967c`.
- **Python** (`requires_python`): `>=3.10`.
- **License** (`license_expression`): Apache-2.0, for the code. The weights are not in the package: see [k2-fsa/OmniVoice](../hugging-face/k2-fsa-omnivoice-at-3fc979d.md). Author: "Han Zhu".
- **Dependencies** (`requires_dist`): `accelerate`, `gradio`, `librosa`, `numpy`, `pydub`, `soundfile`, `tensorboardx`, `torch>=2.4`, `torchaudio>=2.4`, `transformers>=5.3.0`, `webdataset`; extras `eval` and `tn`.
- **Advisories** (`vulnerabilities`): none.
- **Provenance** (Integrity API): one attestation, published by GitHub Actions, repository `k2-fsa/OmniVoice`, workflow `publish.yml`, environment `pypi`.
- **Owners** (`ownership.roles`, read 2026-12-09): one, `zhu-han`.
- **What the wheel imports** (`models/omnivoice.py`, `utils/audio.py`): `transformers` (`HiggsAudioV2TokenizerModel`, `AutoModel`, `AutoTokenizer`, `AutoFeatureExtractor`, `PreTrainedModel`), `torch`, `torchaudio`, `soundfile`, `pydub` and `huggingface_hub`. If the model folder has no `audio_tokenizer/`, `from_pretrained` downloads `eustlb/higgs-audio-v2-tokenizer`. `gradio` serves only `cli/demo.py`.
