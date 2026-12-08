---
title: "opencode: packages/opencode/src/mcp/index.ts at 545f51d"
url: https://github.com/anomalyco/opencode/blob/545f51d26cc39a907d2867492d498d9607ea5fa4/packages/opencode/src/mcp/index.ts
created_at: 2026-12-04T14:40:54-03:00
updated_at: 2026-12-04T14:40:54-03:00
tool: docs/web/tools/github-repositories.md
---

# opencode: packages/opencode/src/mcp/index.ts at 545f51d

The file is over 30 KB, so this page holds, in our own words, only what Codeman relies on. OpenCode 1.18.32 is the release at this commit.

## Local servers (`connectLocal`)

- A server of `type: "local"` is started by OpenCode itself, over MCP's stdio transport (`StdioClientTransport`): the first item of `command` is the program, the others its arguments.
- Its working directory is `cwd` resolved from the instance's directory, or that directory without `cwd`.
- Its environment is OpenCode's own environment, with the server's `environment` added on top.
- Its standard error is piped to OpenCode, not mixed with the protocol on standard output.
- Connecting waits at most the server's `timeout`, or 30 seconds (`DEFAULT_TIMEOUT`); a server that does not connect is marked failed, and OpenCode goes on without it.

## Which servers connect (`create`)

- A server whose `enabled` is `false` is not started.
- Once connected, OpenCode lists the server's tools when the server declares the `tools` capability (`McpCatalog.defs`, with the server's `timeout`).

## Tools and their timeouts (`tools`, `requestTimeout`)

- Each tool of a connected server is offered to the model under the name `McpCatalog.toolName(server, tool)`: the server's and the tool's names, each with characters other than letters, digits, `_` and `-` replaced by `_`, joined by `_`.
- A tool call's timeout is the server's `timeout`, else the configuration's `experimental.mcp_timeout`, else none of OpenCode's own.
