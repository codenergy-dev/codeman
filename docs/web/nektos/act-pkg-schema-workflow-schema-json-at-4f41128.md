---
title: "act: pkg/schema/workflow_schema.json at 4f41128"
url: https://github.com/nektos/act/blob/4f411281417e88660bea1c1a1749aa71ae0bd60f/pkg/schema/workflow_schema.json
created_at: 2026-11-27T20:33:08-03:00
updated_at: 2026-11-27T20:33:08-03:00
tool: docs/web/tools/github-repositories.md
---

# act: pkg/schema/workflow_schema.json at 4f41128

The schema act 0.2.89 checks every workflow file against before it reads it (`Workflow.UnmarshalYAML` in [`pkg/model/workflow.go`](act-pkg-model-workflow-go-at-4f41128.md)). The file is 86 KB, so only what Codeman relies on is here.

## `concurrency-mapping`

- Its properties are `group` (a non-empty string, required) and `cancel-in-progress` (a boolean). There is no `queue`.
- The mapping has no `loose-value-type`, so any other key, such as `queue: max`, fails the check with "Unknown Property queue" ([`schema.go`](act-pkg-schema-schema-go-at-4f41128.md), `Node.checkMapping`), and act stops before any job.

## `job-concurrency`

- A job's `concurrency` is a non-empty string or a `concurrency-mapping`.
- Its expressions may use the `github`, `inputs`, `vars`, `needs`, `strategy` and `matrix` contexts.

## `workflow-job`

- A job that calls a reusable workflow (`uses`) may have `name`, `uses`, `with`, `secrets`, `needs`, `if`, `permissions`, `concurrency` and `strategy`.
