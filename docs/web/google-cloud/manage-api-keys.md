---
title: Manage API keys
url: https://docs.cloud.google.com/docs/authentication/api-keys
created_at: 2026-12-29T19:33:34-03:00
updated_at: 2026-12-29T19:33:34-03:00
tool: docs/web/tools/google-cloud.md
---

# Manage API keys

What Codeman relies on, in its own words. The page may be copied, but it prints an example with the form of a real key, which a scanner would take for a leaked one.

## The form of a key

("API key components")

- The key itself is a string, which the page calls encrypted. The only example starts with `AIza` and has 39 characters: letters, digits, `-` and `_`.
- The page does not promise this form for every key.
- A key also has an ID, which administrative tools use. The ID gives no access.
