---
title: Stream pod logs
url: https://docs.runpod.io/api-reference-v2/pods/stream-pod-logs
created_at: 2026-12-12T12:28:25-03:00
updated_at: 2026-12-12T12:28:25-03:00
tool: docs/web/tools/runpod.md
---

# Stream pod logs

What Codeman relies on, in its own words. The documentation states no license that allows copying it.

## Request

- `GET /v2/pods/{id}/logs`, with an API key of scope `pods:read` ("Required API key scope").
- `source`: `container`, the container's standard output and error, or `system`, the host's lifecycle stream; both when omitted (schema `LogSource`).
- `tail`: the past lines sent before the live stream, 100 by default, 0 to 5,000; ignored with `since` or `Last-Event-ID` (parameter `LogTail`).
- `since`, an RFC 3339 time, or the `Last-Event-ID` header, a time this endpoint sent: where the stream resumes (parameters `LogSince`, `LogLastEventID`).

## Response

- `200`, `text/event-stream`: one event per line, its `id` the line's time, its `data` a JSON object with `source`, `line` and `ts` ("Responses").
- The stream stays open (`Connection: keep-alive`): a reader that wants the past lines only closes it after them.
- `401`, `403`, `404`, `429`, and errors as `application/problem+json`.
