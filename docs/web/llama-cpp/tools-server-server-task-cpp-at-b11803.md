---
title: tools/server/server-task.cpp at b11803
url: https://github.com/ggml-org/llama.cpp/blob/b11803/tools/server/server-task.cpp
created_at: 2026-12-17T14:36:30-03:00
updated_at: 2026-12-17T14:36:30-03:00
tool: docs/web/tools/llama-cpp.md
---

# tools/server/server-task.cpp at b11803

What Codeman relies on, in its own words: the file is larger than the repository should hold (69 KB). Each fact names the function it comes from.

## The prompt cache

`llama-server` keeps the state of earlier prompts in the host's memory, to give it back to a slot whose next prompt starts the same way. Its limit is [`--cache-ram`](common-arg-cpp-at-b11803.md#the-hosts-memory), 8,192 MiB by default ([common/common.h](common-common-h-at-b11803.md)).

- **The limit holds** (`server_prompt_cache::alloc`): a prompt whose state alone exceeds the limit is not kept. Before another is kept, the oldest go until both fit, so the cache makes room first and never passes its limit.
- **What an entry counts** (`alloc`): the state of the slot's K/V cache, the draft model's, and the prompt's context checkpoints.
- **When memory runs out** (`alloc`): a failed allocation lowers the limit to 40% of what the cache holds, and the server goes on.
- **Its token limit** (`server_prompt_cache::update`) grows with the memory limit, so the memory decides.
