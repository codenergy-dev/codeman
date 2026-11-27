---
title: "opencode: packages/opencode/src/session/session.ts at 545f51d"
url: https://github.com/anomalyco/opencode/blob/545f51d26cc39a907d2867492d498d9607ea5fa4/packages/opencode/src/session/session.ts
created_at: 2026-11-27T16:03:15-03:00
updated_at: 2026-11-27T16:03:15-03:00
tool: docs/web/tools/github-repositories.md
---

# opencode: packages/opencode/src/session/session.ts at 545f51d

The file is about 36 KB, so this page holds only what Codeman relies on: which session is the last one, and when a session's parts are stored.

## The last session

- `Session.list` reads the sessions from OpenCode's database, newest first: ordered by `time_updated`, then by `id`, both descending. So `opencode run --continue` takes the session that changed last ([run.ts](opencode-packages-opencode-src-cli-cmd-run-ts-at-545f51d.md)).

## Parts as they are stored

- `updatePart` publishes a `PartUpdated` event with a copy of the whole part: a tool call as it goes from `pending` to `running` to `completed` or `error`, and a text or reasoning part when it starts and ends ([processor.ts](https://github.com/anomalyco/opencode/blob/545f51d26cc39a907d2867492d498d9607ea5fa4/packages/opencode/src/session/processor.ts)).
- `updatePartDelta` publishes only a `PartDelta` event, with the piece of text streamed. The part itself is written again when it ends.
- So a process stopped in the middle of a request keeps the session's history up to its last stored part: earlier messages and tool calls stay, a tool call stopped while `pending` or `running` stays in that state, and text still streaming may be missing. The next request replays such a tool call to the model as failed, with `[Tool execution was interrupted]` ([message-v2.ts](opencode-packages-opencode-src-session-message-v2-ts-at-545f51d.md), `toModelMessages`).
