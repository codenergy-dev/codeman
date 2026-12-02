---
title: "cel-spec: doc/langdef.md at 3dd8162"
url: https://github.com/cel-expr/cel-spec/blob/3dd8162270505540492e4198a35717c173e1506a/doc/langdef.md
created_at: 2026-11-30T13:39:20-03:00
updated_at: 2026-11-30T13:39:20-03:00
tool: docs/web/tools/github-repositories.md
---

# cel-spec: doc/langdef.md at 3dd8162

The reference of the Common Expression Language (CEL), at commit `3dd8162` of `cel-expr/cel-spec`, which `google/cel-spec` now redirects to. The repository is under the Apache License 2.0, but the file is about 84 KB, so this page holds, in Codeman's words, only what Codeman relies on, each fact naming its section.

Google's Workload Identity Federation takes attribute mappings and attribute conditions as CEL expressions, and points to this file's standard definitions for the operators and functions they may use ([Workload Identity Federation](../google-cloud/workload-identity-federation.md#attribute-mappings)).

## Facts

- **Standard functions.** The section "Standard Definitions" lists the predefined operators, functions and constants, with their overloads; "Standard Environment" describes each one.
- **`startsWith`.** `string.startsWith(string) -> bool` tests whether the string starts with the given prefix, such as `"foobar".startsWith("foo")`, which is `true` ("Standard Environment", **startsWith**). `endsWith`, `contains` and `matches` are its siblings there.
- **Logical operators.** `&&` and `||` are commutative and tolerate errors: `false && <error>` is `false`, and `true || <error>` is `true` ("Logical Operators").
