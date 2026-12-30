---
title: Management API Keys
url: https://openrouter.ai/docs/guides/overview/auth/management-api-keys
created_at: 2026-12-30T12:48:00-03:00
updated_at: 2026-12-30T12:48:00-03:00
tool: docs/web/tools/openrouter.md
---

# Management API Keys

What Codeman relies on, in its own words. The page's license does not allow copying it.

- **Fixed at creation** ("Creating a Management API Key", "Expiration"): a key's scope, permissions and expiration cannot be changed. Another key takes its place.
- **Expiration** ("Expiration"): OpenRouter recommends one on every management key. An expired key answers `401` with `API key expired`.
- **Scope** ("Scope"): the whole organization, or one workspace. A key of a workspace cannot read the credits, and gets `403`.
- **Access level** ("Permissions"): organizations choose it for each key.
  - **Read/write** calls every management route of its scope.
  - **Read only** makes every read of its scope, and gets `403` for anything that creates, changes or deletes. The two routes that read a guardrail policy's assignment are refused too, since reading creates it.
  - **Custom** gives read, or read and write, for each resource chosen.
- **What a key does not say.** The page describes no way to read a key's access level. On the date above, the OpenAPI description of [`GET /api/v1/key`](get-current-api-key.md) had no field for it either, only `is_management_key`.
