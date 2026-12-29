---
title: gcloud iam workload-identity-pools create
url: https://docs.cloud.google.com/sdk/gcloud/reference/iam/workload-identity-pools/create
created_at: 2026-12-29T18:54:55-03:00
updated_at: 2026-12-29T18:54:55-03:00
tool: docs/web/tools/google-cloud.md
---

# gcloud iam workload-identity-pools create

Google's page has no Markdown source, so this page holds, in Codeman's words, only what the operator's setup script relies on; each fact names the section of the page it comes from.

## Synopsis

```
gcloud iam workload-identity-pools create (WORKLOAD_IDENTITY_POOL : --location=LOCATION) [--description=DESCRIPTION] [--disabled] [--display-name=DISPLAY_NAME] [--inline-trust-config-file=INLINE_TRUST_CONFIG_FILE] [--mode=MODE] [--inline-certificate-issuance-config-file=INLINE_CERTIFICATE_ISSUANCE_CONFIG_FILE     | --[no-]use-default-shared-ca] [GCLOUD_WIDE_FLAG …]
```

## Facts

- Creates a workload identity pool, by its ID and its location, such as `--location=global` (POSITIONAL ARGUMENTS, EXAMPLES).
- `--display-name` has at most 32 characters, and `--description` at most 256 (FLAGS).
- A pool made with `--disabled` exchanges no token, and the tokens it gave reach nothing until it is enabled again (FLAGS).
- It also takes the flags every `gcloud` command takes, among them `--project` (GCLOUD WIDE FLAGS).
