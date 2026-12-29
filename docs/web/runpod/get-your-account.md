---
title: Get your account
url: https://docs.runpod.io/api-reference-v2/account/get-your-account
created_at: 2026-12-29T18:54:50-03:00
updated_at: 2026-12-29T18:54:50-03:00
tool: docs/web/tools/runpod.md
---

# Get your account

What Codeman relies on, in its own words. The documentation states no license that allows copying it.

- `GET https://api.runpod.io/v2/account`, with the key as the bearer token: the account the key belongs to (OpenAPI `getAccount`).
- The key needs the scope `account:read` (the line before the OpenAPI excerpt).
- `200` gives `id`, such as `user_2abc123`, and `email` (OpenAPI schema `Account`). Nothing of it says what the key may do.
- `401` answers a missing or invalid key. `403` answers a key that is valid and lacks access. `429` answers too many requests (OpenAPI `responses`).
