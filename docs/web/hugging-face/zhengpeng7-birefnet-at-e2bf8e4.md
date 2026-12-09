---
title: ZhengPeng7/BiRefNet at e2bf8e4
url: https://huggingface.co/ZhengPeng7/BiRefNet/tree/e2bf8e4460fc8fa32bba5ea4d94b3233d367b0e4
created_at: 2026-12-08T21:01:06-03:00
updated_at: 2026-12-08T21:01:06-03:00
tool: docs/web/tools/hugging-face.md
---

# ZhengPeng7/BiRefNet at e2bf8e4

What Codeman relies on, in its own words, from the Hub's model information at this commit, the model's small files and its card (`README.md`) at the same commit (see the tool). The weights were not downloaded.

## Model information (`/api/models/ZhengPeng7/BiRefNet/revision/e2bf8e4…?blobs=true`)

- **`sha`:** `e2bf8e4460fc8fa32bba5ea4d94b3233d367b0e4`, the head of `main` on 2026-12-08.
- **`createdAt`:** 2024-07-12. **`lastModified`:** 2026-02-04.
- **`private`:** false. **`gated`:** false. **`disabled`:** false.
- **`cardData.license`:** `mit`; `cardData.repo_url` `https://github.com/ZhengPeng7/BiRefNet`, whose license GitHub reports as MIT.
- **`pipeline_tag`:** `image-segmentation`. **`library_name`:** `birefnet`. **`tags`** include `background-removal`, `transformers` and `custom_code`.
- **`safetensors`:** 220,700,242 parameters (F16 220,202,578; I64 497,664).

## Files (`siblings`, with `blobs=true`)

| File | Bytes | Note |
| --- | --- | --- |
| `model.safetensors` | 444,473,596 | `lfs.sha256` `9ab37426bf4de0567af6b5d21b16151357149139362e6e8992021b8ce356a154` |
| `birefnet.py` | 91,896 | The model's code |
| `BiRefNet_config.py` | 298 | Its configuration class |
| `config.json`, `requirements.txt`, `handler.py`, `README.md`, `.gitattributes`, `.gitignore` | Small | |

- **License files:** none in the model repository.
- **Pickled files** (`.bin`, `.pt`, `.pth`): none.

## Loading it (`config.json`, `birefnet.py`, the card)

- **Custom code.** `config.json`'s `auto_map` maps `AutoModelForImageSegmentation` to `birefnet.BiRefNet` and `AutoConfig` to `BiRefNet_config.BiRefNetConfig`. The card loads it with `AutoModelForImageSegmentation.from_pretrained('ZhengPeng7/BiRefNet', trust_remote_code=True)` ("1. Load BiRefNet"): `transformers` then runs `birefnet.py` from the repository, at the revision it is given.
- **Its imports** (`birefnet.py`): `torch`, `torchvision` (`deform_conv2d`, and backbones), `timm.layers`, `kornia.filters`, `einops`, `numpy` and `transformers`.
- **No other download.** `config.json` sets `bb_pretrained` to false, so the backbone is not loaded from `~/weights` with `torch.load` (`build_backbone`, `load_weights`); the weights come from `model.safetensors`.
- **`requirements.txt`** lists `torch==2.5.1`, `numpy<2`, `opencv-python`, `timm`, `scipy`, `scikit-image`, `kornia`, `einops`, `tqdm`, `prettytable`, `transformers`, `huggingface-hub>0.25` and `accelerate`: the training repository's, wider than what `birefnet.py` imports.
- **Inference** ("Use the loaded BiRefNet for inference"): the image resized to 1024×1024, normalized with ImageNet's mean and deviation, half precision on a GPU; the last output's `sigmoid` is the mask, resized back and set as the image's alpha channel.
