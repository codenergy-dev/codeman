---
title: src/huggingface_hub/hf_api.py at v2.6.0
url: https://github.com/huggingface/huggingface_hub/blob/v2.6.0/src/huggingface_hub/hf_api.py
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/hugging-face.md
---

# src/huggingface_hub/hf_api.py at v2.6.0

What Codeman relies on, in its own words: the file is larger than the repository should hold (727 KB). The Hub's official Python client, released on 2026-12-04. This page covers what tells a model's kind; the request and the fields of [v2.2.0's page](src-huggingface-hub-hf-api-py-at-v2-2-0.md) are unchanged.

## Fields of `ModelInfo` that tell a model's kind

As the JSON of `GET /api/models/{repo_id}/revision/{revision}` names them (`ModelInfo.__init__`):

- **`pipeline_tag`** (`ModelInfo.pipeline_tag`, "Pipeline tag associated with the model"): optional. The client's comment on the field of the same name in its model filter points to `packages/tasks/src/pipelines.ts` in huggingface.js for the possible values ([that file](huggingface-js-packages-tasks-src-pipelines-ts-at-9e6a8fa.md)).
- **`library_name`** (`ModelInfo.library_name`, "Library associated with the model"): optional, such as `diffusers` or `transformers`.
- **`tags`** (`ModelInfo.tags`): the card's tags plus "extra tags computed by the Hub (e.g. supported libraries, model's arXiv)". For diffusers models these include `diffusers:<pipeline class>`, as seen on the models recorded in this directory.
- **`cardData`** (`ModelInfo.card_data`, a `ModelCardData`): the card's metadata, including `license`, `license_name`, `license_link`, `base_model`, `pipeline_tag` and `library_name` as the author wrote them.
- **`config`** (`ModelInfo.config`): "Model configuration", optional.
- **`transformersInfo`** (`ModelInfo.transformers_info`): "Transformers-specific info (auto class, processor, etc.)", optional.
- **`gguf`** (`ModelInfo.gguf`): "GGUF information of the model", optional.

## Caveat

- The class's docstring: "Most attributes of this class are optional. This is because the data returned by the Hub depends on the query made."
