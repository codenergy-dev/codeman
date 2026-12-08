---
title: Video Generation
url: https://openrouter.ai/docs/guides/overview/multimodal/video-generation
created_at: 2026-12-08T20:27:37-03:00
updated_at: 2026-12-08T20:27:37-03:00
tool: docs/web/tools/openrouter.md
---

# Video Generation

What Codeman relies on, in its own words. The page's license does not allow copying it. The API's own reference is [Video Generation API](video-generation-api.md).

## Models

- `GET /api/v1/videos/models` lists each video model with `id`, `hugging_face_id` (or null), `supported_durations`, `supported_resolutions`, `supported_aspect_ratios`, `supported_sizes`, `supported_frame_images` (`first_frame`, `last_frame`), `supported_tasks` (`generate`, `edit`, `extend`), `generate_audio` (the default), `seed`, `pricing_skus` and `allowed_passthrough_parameters` ("Via the Video Models API").
- The catalog shows one provider endpoint per model; another provider may differ. A value outside the model's lists answers `400` with the supported values ("Via the Video Models API").
- `GET /api/v1/models?output_modalities=video` lists them in the general catalog ("Via the Models API").

## Request

`POST /api/v1/videos` ("Request Parameters"):

| Field | What it does |
| --- | --- |
| `model`, `prompt` | `prompt` is required except for upscaling, and models that generate from an image alone |
| `duration`, `resolution`, `aspect_ratio`, `size` | Seconds; `480p` to `4K`; `16:9` and others; or `WIDTHxHEIGHT` |
| `frame_images` | Image-to-video: entries `{ type: "image_url", image_url: { url }, frame_type: "first_frame" \| "last_frame" }`; `url` is public HTTPS or a base64 data URL ("Image-to-Video (frame_images)") |
| `input_references` | Reference-to-video guidance; `frame_images` win when both are set ("Using Images") |
| `generate_audio` | Audio with the video; the endpoint's default, which can be `false`, when absent |
| `seed`, `callback_url`, `provider` | Optional; `provider.only` pins a provider, and there is no fallback between providers ("Provider routing") |

## Lifecycle

1. Submit: `202` with `id`, `polling_url` and `status: "pending"` ("Submit Response (202 Accepted)").
2. Poll `polling_url` until `completed`, `failed`, `cancelled` or `expired`, the terminal statuses ("Job Statuses").
3. Download from `unsigned_urls`, with the same bearer key as polling; the content endpoint answers `404` before `completed` ("Downloading the Video").

- A completed poll has `generation_id`, `unsigned_urls`, `usage.cost` and `usage.is_byok`, and may have `urls`: signed links that work without a key until `expires_at`, answer a `302` redirect, and must not be logged or shared ("Poll Response", "Downloading the Video").
- Generation takes from 30 seconds to several minutes; poll about every 30 seconds ("Best Practices").
- Video generation is not eligible for zero data retention: the provider keeps the output briefly so it can be fetched ("Zero Data Retention").
- A `402` at submit while the balance is positive can be the in-flight budget, which holds each running job's estimated cost; `GET /api/v1/key` shows `limit_remaining` but not the in-flight budget ("Troubleshooting").
