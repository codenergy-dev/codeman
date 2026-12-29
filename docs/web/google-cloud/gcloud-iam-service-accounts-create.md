---
title: gcloud iam service-accounts create
url: https://docs.cloud.google.com/sdk/gcloud/reference/iam/service-accounts/create
created_at: 2026-12-29T18:54:54-03:00
updated_at: 2026-12-29T18:54:54-03:00
tool: docs/web/tools/google-cloud.md
---

# gcloud iam service-accounts create

Google's page has no Markdown source, so this page holds, in Codeman's words, only what the operator's setup script relies on; each fact names the section of the page it comes from.

## Synopsis

```
gcloud iam service-accounts create NAME [--description=DESCRIPTION] [--display-name=DISPLAY_NAME] [GCLOUD_WIDE_FLAG …]
```

## Facts

- Creates a service account with a name, which becomes the first part of its email. Later commands name the account by that email (DESCRIPTION, POSITIONAL ARGUMENTS).
- `--display-name` and `--description` are texts for a person (FLAGS).
- It also takes the flags every `gcloud` command takes, among them `--project` (GCLOUD WIDE FLAGS).
