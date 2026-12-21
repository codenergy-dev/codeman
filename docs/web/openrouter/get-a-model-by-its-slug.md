---
title: Get a model by its slug
url: https://openrouter.ai/docs/api/api-reference/models/get-a-model-by-its-slug
created_at: 2026-12-08T20:28:01-03:00
updated_at: 2026-12-08T20:28:01-03:00
tool: docs/web/tools/openrouter.md
---

# Get a model by its slug

What Codeman relies on, in its own words. The page's license does not allow copying it.

- **Request:** `GET https://openrouter.ai/api/v1/model/{author}/{slug}`; the slug may carry a variant suffix such as `:free`, and known aliases resolve (the operation's description, OpenAPI `servers`).
- **Answer:** `200` with `data`, one model with the fields of the [models list](list-all-models-and-their-properties.md): `architecture` and `endpoints` among them (`ModelResponse`).
- **Errors:** `403`, `404` and `500` (OpenAPI `responses`).
