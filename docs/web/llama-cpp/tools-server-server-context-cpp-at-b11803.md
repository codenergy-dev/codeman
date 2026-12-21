---
title: tools/server/server-context.cpp at b11803
url: https://github.com/ggml-org/llama.cpp/blob/b11803/tools/server/server-context.cpp
created_at: 2026-12-17T14:36:30-03:00
updated_at: 2026-12-17T14:36:30-03:00
tool: docs/web/tools/llama-cpp.md
---

# tools/server/server-context.cpp at b11803

What Codeman relies on, in its own words: the file is larger than the repository should hold (293 KB). Each fact names the function or message it comes from.

## The prompt cache's start

- The model's load creates the [prompt cache](tools-server-server-task-cpp-at-b11803.md) unless its limit is 0, and logs "prompt cache is enabled, size limit: 8192 MiB" at the default.
- A decision model has none unless `--cache-ram` is given.
- With `cache_idle_slots`, an idle slot's prompt goes to the cache when a new task starts.

## Context checkpoints

Copies of a part of a slot's state, in the host's memory, from which the server goes on when a prompt changes after its start. They belong to the slot, so the prompt cache's limit does not count them until the slot's prompt is kept there.

- **Which models:** those whose memory cannot remove a part of a sequence, or only up to a bound, and those with sliding window attention (the comment at `do_checkpoint`).
- **How many:** at most `n_ctx_checkpoints` per slot (`create_checkpoint`); at the limit, the oldest goes.
- **How often:** more than `checkpoint_min_step` tokens after the last one, and also at the last user message and near the prompt's end (`do_checkpoint`).
- **Their size** is the model's: the partial state of the slot (`LLAMA_STATE_SEQ_FLAGS_PARTIAL_ONLY`), which the log gives in MiB at the trace level.
