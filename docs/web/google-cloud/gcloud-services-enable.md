---
title: gcloud services enable
url: https://docs.cloud.google.com/sdk/gcloud/reference/services/enable
created_at: 2026-12-29T18:54:51-03:00
updated_at: 2026-12-29T18:54:51-03:00
tool: docs/web/tools/google-cloud.md
---

# gcloud services enable

Google's page has no Markdown source, so this page holds, in Codeman's words, only what the operator's setup script relies on; each fact names the section of the page it comes from.

## Synopsis

```
gcloud services enable SERVICE [SERVICE …] [--async] [GCLOUD_WIDE_FLAG …]
```

## Facts

- Enables one or more services, such as `iam.googleapis.com`, for a project (DESCRIPTION, EXAMPLES).
- It waits until the operation ends, unless `--async` is given (FLAGS).
- It also takes the flags every `gcloud` command takes, among them `--project` (GCLOUD WIDE FLAGS).
