---
title: types/model/capability.go at v0.40.10
url: https://github.com/ollama/ollama/blob/v0.40.10/types/model/capability.go
created_at: 2026-12-08T17:31:25-03:00
updated_at: 2026-12-08T17:31:25-03:00
tool: docs/web/tools/ollama.md
license: MIT
---

# types/model/capability.go at v0.40.10

```go
package model

type Capability string

const (
	CapabilityCompletion = Capability("completion")
	CapabilityTools      = Capability("tools")
	CapabilityInsert     = Capability("insert")
	CapabilityVision     = Capability("vision")
	CapabilityEmbedding  = Capability("embedding")
	CapabilityThinking   = Capability("thinking")
	CapabilityImage      = Capability("image")
	CapabilityAudio      = Capability("audio")
	CapabilityDecision   = Capability("decision")
	CapabilitySpeech     = Capability("speech")
)

// IsValid reports whether c is recognized, such as "decision"; empty or unknown labels are invalid.
func (c Capability) IsValid() bool {
	switch c {
	case CapabilityCompletion, CapabilityTools, CapabilityInsert, CapabilityVision,
		CapabilityEmbedding, CapabilityThinking, CapabilityImage, CapabilityAudio, CapabilityDecision,
		CapabilitySpeech:
		return true
	default:
		return false
	}
}

func (c Capability) String() string {
	return string(c)
}
```
