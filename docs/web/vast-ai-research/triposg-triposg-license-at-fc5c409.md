---
title: "TripoSG: triposg/LICENSE at fc5c409"
url: https://github.com/VAST-AI-Research/TripoSG/blob/fc5c40990181e2a756c4e0b1c2f4d6b5202faf8c/triposg/LICENSE
created_at: 2026-12-08T21:02:14-03:00
updated_at: 2026-12-08T21:02:14-03:00
tool: docs/web/tools/github-repositories.md
---

# TripoSG: triposg/LICENSE at fc5c409

What Codeman relies on, in its own words: the license file inside `triposg/`, the package that holds TripoSG's model code (its transformer, VAE, scheduler, pipeline and mesh extraction). The text is Tencent's, which allows no copy outside its terms.

- **Which license** (its first lines): the "Tencent Hunyuan FlashVDM Community License Agreement", release date March 19, 2025, not the MIT License of the repository's root `LICENSE`. GitHub's API reports the repository as MIT, from the root file only.
- **Territory** (definition l, section 2, section 5 c): the worldwide territory excluding the European Union, the United Kingdom and South Korea. The license is granted for the territory only, and the works, their output or results must not be used, reproduced, modified, distributed or displayed outside it.
- **Size of the licensee** (section 4): above 1 million monthly active users on the release date, a license must be requested from Tencent.
- **Distribution** (section 3): a copy of the agreement and a notice text to every recipient; additional terms for modifications are allowed only within the agreement.
- **Use** (section 5, Exhibit A): an acceptable use policy, incorporated by reference, that must be passed on to users.
- **Where the code comes from** ([NOTICE](triposg-notice-at-fc5c409.md), the files' headers):
  - `triposg/models/transformers/triposg_transformer.py`, the DiT that generates the shape, opens with "This code is based on Tencent HunyuanDiT … licensed under the Tencent Hunyuan Community License Agreement", and quotes that agreement: its territory excludes the European Union, and above 100 million monthly active users a license must be requested.
  - `triposg/inference_utils.py` (`flash_extract_geometry`), `triposg/models/attention_processor.py` (`FlashTripoSGAttnProcessor2_0`, "flashvdm topk") and the VAE's `set_flash_decoder` carry FlashVDM's fast decoder.
  - The pipeline's other path, `hierarchical_extract_geometry` with `use_flash_decoder=False`, uses `skimage.measure.marching_cubes`, yet still runs the HunyuanDiT-based transformer.
