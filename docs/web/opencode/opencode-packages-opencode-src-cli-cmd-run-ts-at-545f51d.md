---
title: "opencode: packages/opencode/src/cli/cmd/run.ts at 545f51d"
url: https://github.com/anomalyco/opencode/blob/545f51d26cc39a907d2867492d498d9607ea5fa4/packages/opencode/src/cli/cmd/run.ts
created_at: 2026-11-27T16:03:15-03:00
updated_at: 2026-11-27T16:03:15-03:00
tool: docs/web/tools/github-repositories.md
---

# opencode: packages/opencode/src/cli/cmd/run.ts at 545f51d

The file is about 32 KB, so this page holds only what Codeman relies on: how `opencode run` picks the session it continues, and how it ends.

## The session it continues

- `--continue` (`-c`) continues "the last session"; `--session` (`-s`) names one; `--fork` copies it first (the `continue`, `session` and `fork` options).
- With `--continue` and without `--fork`, the command takes the first session of `sdk.session.list()` that has no `parentID`, so never a subagent's, and sends the message to it. When there is none, it creates a new session (the `base` session, then `sdk.session.create`).
- The message is sent with `client.session.prompt`, as a text part after any files. The session's earlier messages stay: the prompt is added to them.

## How it ends

- Without a terminal (`--format json`, as Codeman runs it), it subscribes to the session's events, sends the prompt, and waits for the loop to end (`finish`).
- A `session.error` event of the session, or a failed prompt, sets `process.exitCode = 1`.
- The file registers no handler for `SIGTERM` or `SIGINT`; neither does [`src/index.ts`](opencode-packages-opencode-src-index-ts-at-545f51d.md), which only calls `process.exit()` once the command returns.
