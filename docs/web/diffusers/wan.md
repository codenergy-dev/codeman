---
title: Wan
url: https://huggingface.co/docs/diffusers/v0.43.0/en/api/pipelines/wan
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/diffusers.md
---

# Wan

What Codeman relies on, in its own words: the page is 96 KB, larger than the repository should hold. Diffusers' page for the Wan video pipelines at `v0.43.0`; each fact names the section it comes from.

## Models

- **Supported checkpoints** (list after the abstract): Wan 2.1 T2V 1.3B and 14B, I2V 14B (480P, 720P), FLF2V 14B, VACE 1.3B and 14B; Wan 2.2 T2V A14B, I2V A14B, TI2V 5B (`Wan-AI/Wan2.2-TI2V-5B-Diffusers`) and Animate 14B.
- **Memory** (abstract and "Text-to-Video Generation"): the Wan 2.1 1.3B model needs 8.19 GB of VRAM; the page's memory-optimized Wan 2.1 text-to-video example needs about 13 GB, using group offloading of the text encoder (`apply_group_offloading`, `block_level`) and of the transformer (`enable_group_offload`, `leaf_level`) to the CPU. The page gives no figure for the 5B.

## Classes

- **`WanPipeline`** (its section): text to video. Its constructor takes `transformer_2` and `boundary_ratio` (the two denoisers of Wan 2.2 A14B) and `expand_timesteps`, which the TI2V 5B's `model_index.json` sets to true.
- **`WanImageToVideoPipeline`** (its section): image to video, and first and last frame to video ("First-Last-Frame-to-Video Generation"). Its constructor also takes `expand_timesteps`, and its image encoder (`CLIPVisionModel`) is optional. The page shows no image-to-video example with the TI2V 5B.
- **Others:** `WanVACEPipeline`, `WanVideoToVideoPipeline`, `WanAnimatePipeline`.

## Output

- Every example ends with `export_to_video(output, "output.mp4", fps=16)` (fps 30 for Animate): frames become an MP4 file. Every example's comment says the pipeline can be moved to `"cuda"`, `"mps"`, `"xpu"` or `"cpu"`.

## Notes

- **LoRAs** ("Notes"): Wan 2.1 and 2.2 accept LightX2V LoRAs to speed up inference; on Wan 2.2's two denoisers, LoRAs load only into the first unless `load_into_transformer_2=True`.
