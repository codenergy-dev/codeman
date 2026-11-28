---
status: pending
created_at: 2026-11-27T14:52:00-03:00
updated_at: 2026-11-27T17:10:00-03:00
commit: 7cffbde
---

# Let the agent use its temporary directory

## Goal

The agent can do scratch work in its own `/tmp`, as its prompt tells it to, without the harness refusing the tool calls that touch it.

## Context

- **What the prompt says.** A routed stage's rules tell the agent to keep scratch work out of the working tree, "in a temporary directory, such as one `mktemp -d` creates under `/tmp`" (`stagePrompt` in `src/prompt.ts`). The sandbox sets `TMPDIR` to `/tmp` for the same reason ([agent sandbox](../runs/agent.md#agent-sandbox)).
- **What the harness allows.** `openCodeConfig` in `src/harness/opencode.ts` sets `external_directory: "deny"` for every path outside the working tree. In OpenCode the last matching rule wins ([permissions](../web/opencode/permissions.md#granular-rules-object-syntax)). So Codeman's `deny` also overrides OpenCode's own default rule that allows `/tmp/opencode/*`.
- **What the sandbox already guarantees.** The agent runs in a jail where every mount is read-only except its copy of the checkout, its home, and its own `/tmp`, `/var/tmp` and `/dev/shm`. Those are empty at the start and gone at the end ([agent sandbox](../runs/agent.md#agent-sandbox)). The jail is the security boundary, not the harness's permission.
- **The denial is not a boundary anyway.** OpenCode recognizes paths only in some `bash` commands ([external directories](../web/opencode/permissions.md#external-directories)). In the live test, `mkdir -p /tmp/opencode/imports` was refused, while `install -d` and `git clone … /tmp/opencode/imports/…` passed.

### What the live test showed (2026-11-26)

Nine agent runs, eight of them on pods, ran on two repositories of a pool.

| Run | Denied tool calls | Effect |
| --- | --- | --- |
| Code stage, a port of two repositories into `tools/` | 17 | The agent cloned the sources into `/tmp/opencode/imports` and could not read them with `read`. It went through `cat` in `bash` instead, and retried `mkdir` four ways |
| Review stage that ran out of budget | 3 | It could not read its own screenshots in `/tmp/opencode`, and built a probe page instead |
| A test, a code and a review stage | 1 each | A retry from the working tree |

The agents lost steps and minutes. On a slow model (~30 tokens per second), each detour costs minutes.

## Decisions

The responsible person approved every recommendation below on 2026-11-27.

1. **Which paths outside the working tree the harness allows.**
   - (a) `/tmp`, `/var/tmp` and `/dev/shm`, at any depth, the sandbox's own scratch places. Everything else stays denied.
   - (b) Every path, since the jail is the boundary. The agent could then also read system files, such as global headers or a tool's documentation, but the harness would no longer keep it focused on the checkout.
   - (c) A directory of Codeman's under `/tmp`, such as `/tmp/codeman-scratch/`, named in the prompt.

   **Recommendation: (a).** It matches what the prompt and `TMPDIR` already say, and lets `mktemp -d` work as it is. It keeps the rest of the runner out of the agent's way. **Answer (2026-11-27): as recommended.**
2. **What the prompt says.** Options: (a) keep the current sentence, which becomes true; (b) also say that the harness refuses the other paths outside the working tree, so the agent does not try them. **Recommendation: (b),** in one clause. **Answer (2026-11-27): as recommended.**

## Steps

1. **Third-party code.** Read the saved pages of OpenCode 1.18.32 on how `bash` commands and path tools trigger `external_directory`: `opencode-packages-opencode-src-tool-shell-*.md`, `…-tool-read-ts-…`, `…-tool-write-ts-…` and `…-tool-edit-ts-…` in `docs/web/opencode/`. Add the page that matches patterns if it is missing. Done when this plan records how `/tmp`, `/tmp/x` and `/tmp/x/y` match a rule, and whether a rule for `/tmp/*` also covers `cd /tmp`.
2. **Configuration.** Write a failing test in `src/harness/opencode.test.ts` for the rules of decision 1: `"*": "deny"` first, then `allow` for each allowed path and its contents. Then change `openCodeConfig`. Done when the test passes and no permission is left as `ask`.
3. **Prompt.** Write a failing test in `src/prompt.test.ts` for decision 2's wording in the routed stages, the plan and the route prompts. Then change `src/prompt.ts`. Done when the test passes.
4. **Docs.** Update `docs/runs/agent.md` (agent sandbox) and `docs/development/dependencies.md` (OpenCode's configuration). Done when `npm run check` passes.
5. **Check on a real run.** The responsible person runs a task whose agent clones another repository for reference. Done when its log shows no `external_directory` refusal for `/tmp`.

## Out of scope

- Changing the sandbox's mounts, or what the agent can write.
- Other harnesses: Codeman drives only OpenCode today.
- Permissions other than `external_directory`.
