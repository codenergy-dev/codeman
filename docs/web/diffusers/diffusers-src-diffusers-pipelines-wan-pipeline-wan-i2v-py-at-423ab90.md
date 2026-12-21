---
title: "diffusers: src/diffusers/pipelines/wan/pipeline_wan_i2v.py at 423ab90"
url: https://github.com/huggingface/diffusers/blob/423ab90580b2847998591669b8326f47b6d14d8b/src/diffusers/pipelines/wan/pipeline_wan_i2v.py
created_at: 2026-12-08T21:01:28-03:00
updated_at: 2026-12-08T21:01:28-03:00
tool: docs/web/tools/github-repositories.md
---

# diffusers: src/diffusers/pipelines/wan/pipeline_wan_i2v.py at 423ab90

What Codeman relies on, in its own words: the file is 40 KB, larger than the repository should hold. `WanImageToVideoPipeline` at `v0.43.0` (commit `423ab90580b2847998591669b8326f47b6d14d8b`), the version decision 2 installs; the file is identical in the 0.43.0 wheel on PyPI. Its [documentation page](wan.md) shows no image-to-video example with the TI2V 5B; this file says how the pipeline runs it. License: Apache-2.0 (`LICENSE` at the commit).

- **Two Wan 2.2 modes** (`__init__`, `prepare_latents`, `__call__`): with `expand_timesteps` true, which the TI2V 5B's `model_index.json` sets, the pipeline encodes only the first frame with the VAE and keeps it fixed through a `first_frame_mask` over the timesteps ("wan 2.2 5b i2v"); the other frames are denoised. Without it (Wan 2.1, Wan 2.2 A14B), it encodes the first frame followed by zeros, or zeros and a `last_image`.
- **No image encoder for the 5B** (`__call__`): image embeddings are computed only when the transformer's `config.image_dim` is set ("only wan 2.1 i2v transformer accepts image_embeds"); `image_encoder` and `image_processor` are optional components (`_optional_components`). So the TI2V 5B's components, loaded with this class, serve image-to-video.
- **Inputs** (`__call__`): `image` (required), `prompt`, `negative_prompt`, `height` 480 and `width` 832 by default, `num_frames` 81, `num_inference_steps` 50, `guidance_scale` 5.0, `generator`, `last_image`, `output_type` `"np"` by default, `max_sequence_length` 512. The image is resized to `height` × `width` (`video_processor.preprocess`).
- **`ftfy` is required** (`basic_clean`): the prompt is cleaned with `ftfy.fix_text` unconditionally, while `ftfy` is imported only when installed; without it the call fails. The text-to-video pipeline guards the same call (`pipeline_wan.py`).
- **Offload order** (`model_cpu_offload_seq`): text encoder, image encoder, transformer, `transformer_2`, VAE.
- **Example** (`EXAMPLE_DOC_STRING`): a Wan 2.1 I2V 14B checkpoint with its CLIP image encoder; the output written with `export_to_video`.
