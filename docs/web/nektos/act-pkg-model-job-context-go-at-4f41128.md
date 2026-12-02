---
title: "act: pkg/model/job_context.go at 4f41128"
url: https://github.com/nektos/act/blob/4f411281417e88660bea1c1a1749aa71ae0bd60f/pkg/model/job_context.go
created_at: 2026-11-30T13:39:20-03:00
updated_at: 2026-11-30T13:39:20-03:00
tool: docs/web/tools/github-repositories.md
license: MIT
---

# act: pkg/model/job_context.go at 4f41128

```go
package model

type JobContext struct {
	Status    string `json:"status"`
	Container struct {
		ID      string `json:"id"`
		Network string `json:"network"`
	} `json:"container"`
	Services map[string]struct {
		ID string `json:"id"`
	} `json:"services"`
}
```
