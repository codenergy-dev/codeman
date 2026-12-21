---
title: Image Generation
url: https://openrouter.ai/docs/guides/overview/multimodal/image-generation
created_at: 2026-12-08T20:27:17-03:00
updated_at: 2026-12-08T20:27:17-03:00
tool: docs/web/tools/openrouter.md
---

# Image Generation

What Codeman relies on, in its own words. The page's license does not allow copying it.

## Models

- `GET /api/v1/images/models` lists every image model: `id`, `architecture` (`input_modalities`, `output_modalities`), `supported_parameters` (typed descriptors: `enum`, `range`, `boolean`; an absent key is unsupported), `supports_streaming`, and the URL of its endpoints ("Via the Image Models API", "Capability Descriptors").
- `GET /api/v1/images/models/{author}/{slug}/endpoints` gives each provider's own `supported_parameters` and `pricing`: lines of `billable` (such as `output_image`, `input_reference`), `unit` (`image`, `megapixel` or `token`) and `cost_usd`, with an optional resolution `variant` ("Per-Endpoint Records").
- `GET /api/v1/models?output_modalities=image` lists them in the general catalog too ("Via the Models API").
- A model that only the Images API serves must be called on `POST /api/v1/images`, not chat completions; every model of the image catalog accepts it ("API Usage").

## Request

`POST /api/v1/images` with a bearer key; body ("Request Parameters", "Image Configuration Options"):

| Field | What it does |
| --- | --- |
| `model`, `prompt` | Required |
| `resolution`, `aspect_ratio`, `size` | Size tier (`1K`, `2K`, …), ratio (`16:9`, …), or a tier or explicit pixels; each model family takes its own subset ("Default Size per Model Family") |
| `output_format` | `png`, `jpeg`, `webp`, `svg` or `gif`; the provider's default when absent |
| `quality`, `background`, `output_compression`, `seed`, `n` | Optional; `n` from 1 to 10, and single-image providers refuse more than 1 |
| `input_references` | Reference or source images for editing: `{ type: "image_url", image_url: { url } }`, an HTTPS URL or a base64 `data:image/...` URL; up to 16, fewer per model. A model whose `input_references` minimum is 1 is an edit model ("Image-to-Image (Reference Images)") |
| `response_format` | `url` for a signed download URL that expires after 24 hours; `b64_json`, the default, for inline base64 |
| `provider` | Routing: `only`, `order`, `ignore`, `sort`, `allow_fallbacks`, `options` |

## Response

- `data` is a list of images, each with `b64_json` or `url`, and `media_type` (such as `image/png`, `image/webp`, `image/svg+xml`) when known; `usage` has tokens and `cost` when available; `expires_at` with URLs ("Response Format", "Inline Base64").
- Streaming and zero-data-retention requests always answer `b64_json` ("Inline Base64").
- The page's example took 94 seconds for one image (the introduction's example).

## Billing

- All or nothing: a completed generation is billed in full; a failed or cancelled one answers `502` and is not billed ("Billing and Cancellation").
- Image requests count against the account's balance, the key's credit limit and the in-flight budget. A spent key limit answers `403` with `error.metadata.limit_source: "openrouter_key_limit"`; the balance or the in-flight budget answer `402` ("Handling 402 and 403 Billing Errors").
