---
title: "VoxCPM: src/voxcpm/model/voxcpm2.py at 19b6bf7"
url: https://github.com/OpenBMB/VoxCPM/blob/19b6bf7590025418821a86dcb817504e0ad7e5df/src/voxcpm/model/voxcpm2.py
created_at: 2026-12-09T00:43:39-03:00
updated_at: 2026-12-09T00:43:39-03:00
tool: docs/web/tools/github-repositories.md
---

# VoxCPM: src/voxcpm/model/voxcpm2.py at 19b6bf7

What Codeman relies on, in its own words: the file is about 54 KB, Apache-2.0 like the rest of the repository ([LICENSE](voxcpm-license-at-19b6bf7.md)), and byte-identical to the module in the `voxcpm` 2.0.3 wheel.

- **Imports:** `torch`, `librosa`, `numpy`, `einops`, `pydantic`, `safetensors` (optional), `tqdm`, and from `transformers` only `LlamaTokenizerFast`. The model itself (`MiniCPMModel`, `VoxCPMLocEnc`, `VoxCPMLocDiTV2`, `UnifiedCFM`, `AudioVAEV2`) is the package's own PyTorch code, not a `transformers` model.
- **`VoxCPM2Model.__init__`:** resolves the device with `resolve_runtime_device` (CUDA, then MPS, then CPU, when none is given); keeps the configured `bfloat16` on CUDA and CPU, and switches to `float32` on MPS. It builds every module in PyTorch's default dtype, `float32` unless the caller changes it, and allocates the KV caches for `max_length` tokens.
- **`from_local(path)`:** reads `config.json` into a pydantic `VoxCPMConfig`; loads `LlamaTokenizerFast` from `path`; loads the audio VAE from `audiovae.safetensors` if present, else `audiovae.pth` with `torch.load(..., weights_only=True)`; converts the model to the configured dtype and the audio VAE to `float32`; loads `model.safetensors` (else `pytorch_model.bin`, also `weights_only=True`) with `load_state_dict(..., strict=False)`, so missing or unexpected keys do not fail. No network access, no `trust_remote_code`.
- **`optimize()`:** wraps the language models, encoder and diffusion estimator in `torch.compile` only on CUDA with `triton` installed; elsewhere it prints a warning and continues uncompiled.
- **`sample_rate`:** the audio VAE's `out_sample_rate`, 48000 for VoxCPM2; reference audio is read with `librosa.load` at the VAE's 16000.
- **Generation (`_generate_with_prompt_cache`):** autoregressive over patches, each decoded by the local diffusion transformer with `inference_timesteps` steps and classifier-free guidance `cfg_value`; with `retry_badcase`, it regenerates when the audio is too long for the text, up to `retry_badcase_max_times`.
