---
title: gcloud projects describe
url: https://docs.cloud.google.com/sdk/gcloud/reference/projects/describe
created_at: 2026-12-29T18:54:53-03:00
updated_at: 2026-12-29T18:54:53-03:00
tool: docs/web/tools/google-cloud.md
---

# gcloud projects describe

Google's page has no Markdown source, so this page holds, in Codeman's words, only what the operator's setup script relies on; each fact names the section of the page it comes from.

## Synopsis

```
gcloud projects describe PROJECT_ID_OR_NUMBER [GCLOUD_WIDE_FLAG …]
```

## Facts

- Prints a project's metadata, by its ID or its number (DESCRIPTION, POSITIONAL ARGUMENTS).
- It fails when the project does not exist, and when the active account may not access it (DESCRIPTION).
- It also takes the flags every `gcloud` command takes, among them `--format` (GCLOUD WIDE FLAGS).
