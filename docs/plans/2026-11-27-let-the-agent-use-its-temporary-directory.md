---
status: completed
created_at: 2026-11-27T14:52:00-03:00
updated_at: 2026-11-27T16:20:00-03:00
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
   - **Done on 2026-11-27,** in `78b1b50`. The shell pages saved before hold only the tool's ID and prompt, so four pages were added, in full: [shell.ts](../web/opencode/opencode-packages-opencode-src-tool-shell-ts-at-545f51d.md), [external-directory.ts](../web/opencode/opencode-packages-opencode-src-tool-external-directory-ts-at-545f51d.md), [permission/index.ts](../web/opencode/opencode-packages-opencode-src-permission-index-ts-at-545f51d.md) and the [wildcard](../web/opencode/opencode-packages-core-src-util-wildcard-ts-at-545f51d.md) it matches with. Commit `545f51d` is tag `v1.18.32`. How OpenCode 1.18.32 matches:
     - **The pattern asked for.** A tool never asks for a path itself, but for `<directory>/*`. `read`, `write` and `edit` take the file's directory, or the path itself when `read` targets a directory (`assertExternalDirectoryEffect`). `bash` takes, for each path argument of `cd`, `rm`, `cp`, `mv`, `mkdir`, `touch`, `chmod`, `chown` and `cat`, the path when it is an existing directory, its parent otherwise; and the `workdir` when it is outside (`collect`, `ask` in shell.ts). Other commands, such as `git clone` or `install -d`, are not checked.
     - **The match.** `*` becomes `.*`, so it crosses `/` (`Wildcard.match`). The rule that wins is the last one in the configuration's order that matches (`evaluate`, `findLast`; `fromConfig` keeps the object's order).
     - **So** `/tmp` (a directory) asks for `/tmp/*`, `/tmp/x` for `/tmp/*` (a file) or `/tmp/x/*` (a directory), and `/tmp/x/y` for `/tmp/x/*`: a rule `/tmp/*` covers all three, and `cd /tmp`. It does not cover `/tmpfoo/x`, which asks for `/tmpfoo/*`. A rule for `/tmp` alone would never match.
     - **Not a boundary.** `path.join` normalizes `..`, so `/tmp/../etc/x` asks for `/etc/*` and is denied. Links are not resolved, though: through a link `/tmp/l` to `/etc`, `read /tmp/l/hostname` passes. The jail stays the boundary, as Context says.
2. **Configuration.** Write a failing test in `src/harness/opencode.test.ts` for the rules of decision 1: `"*": "deny"` first, then `allow` for each allowed path and its contents. Then change `openCodeConfig`. Done when the test passes and no permission is left as `ask`.
   - **Done on 2026-11-27,** in `ea97403`. The rules are `"*": "deny"`, then `"/tmp/*"`, `"/var/tmp/*"` and `"/dev/shm/*"` as `allow`: per step 1, `<dir>/*` covers the directory itself and its contents, so no rule for the bare path is needed. The three paths are `TEMP_DIRS` in `src/sandbox.ts`, which the jail's script, the configuration and the prompts share. The test also checks a few patterns against OpenCode's documented matching.
   - **Spot check.** The pinned binary, integrity-checked, ran in a Docker container with no network, against a scripted local model and this configuration. `mkdir -p /tmp/opencode/imports/x`, `cd /tmp && ls`, a `workdir` in `/tmp`, `write` and `read` at depth under `/tmp`, `read /tmp`, `mkdir` in `/var/tmp` and `touch` in `/dev/shm` passed. `read /etc/hostname`, `cat /etc/hostname`, `mkdir -p /tmpfoo/x` and `read /tmp/../etc/hostname` were denied. A `read` through a link under `/tmp` to `/etc` passed, as step 1 says.
3. **Prompt.** Write a failing test in `src/prompt.test.ts` for decision 2's wording in the routed stages, the plan and the route prompts. Then change `src/prompt.ts`. Done when the test passes.
   - **Done on 2026-11-27,** in `ea97403`. The routed stages' scratch rule ends with "Outside the working tree, the harness allows tool calls only on `/tmp`, `/var/tmp` and `/dev/shm`." The plan and route prompts get the same clause as a rule of its own, which adds where to keep scratch work.
4. **Docs.** Update `docs/runs/agent.md` (agent sandbox) and `docs/development/dependencies.md` (OpenCode's configuration). Done when `npm run check` passes.
   - **Done on 2026-11-27,** in `ea97403`. Also updated `docs/tasks/stages.md` (scratch work), which describes what the agents are told. `npm run check` passes but for the known `src/gateway/bootstrap.test.ts` failure on macOS ("without curl or wget, python3 downloads and checks"), unrelated.
5. **Check on a real run.** The responsible person runs a task whose agent clones another repository for reference. Done when its log shows no `external_directory` refusal for `/tmp`.
   - **Left to the responsible person.**

## Out of scope

- Changing the sandbox's mounts, or what the agent can write.
- Other harnesses: Codeman drives only OpenCode today.
- Permissions other than `external_directory`.
