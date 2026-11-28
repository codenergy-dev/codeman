---
title: "opencode: packages/core/src/util/wildcard.ts at 545f51d"
url: https://github.com/anomalyco/opencode/blob/545f51d26cc39a907d2867492d498d9607ea5fa4/packages/core/src/util/wildcard.ts
created_at: 2026-11-27T15:26:30-03:00
updated_at: 2026-11-27T15:26:30-03:00
tool: docs/web/tools/github-repositories.md
license: MIT
---

# opencode: packages/core/src/util/wildcard.ts at 545f51d

```ts
export * as Wildcard from "./wildcard"

export function match(input: string, pattern: string) {
  const normalized = input.replaceAll("\\", "/")
  let escaped = pattern
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".")

  if (escaped.endsWith(" .*")) escaped = escaped.slice(0, -3) + "( .*)?"

  return new RegExp("^" + escaped + "$", process.platform === "win32" ? "si" : "s").test(normalized)
}
```
