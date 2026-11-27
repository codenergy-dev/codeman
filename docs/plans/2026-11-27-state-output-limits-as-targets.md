---
status: completed
created_at: 2026-11-27T16:35:00-03:00
updated_at: 2026-11-27T18:30:00-03:00
commit: 7cffbde
---

# State output limits as targets

## Goal

Agents stop counting characters and rewriting `.codeman/output.json` to trim texts that Codeman would accept anyway. The limits keep their values and settings.

## Context

- **What the agent is told.** "Limits, in characters: `summary` and `reason` up to 2000 each, `commitMessage` up to 1000; …" (`limitsText` in `src/prompt.ts`). The values come from settings such as `max-summary-chars` ([agent output limits](../settings/reference.md#agent-output-limits)).
- **What Codeman accepts.** Up to twice each limit (`MARGIN` in `src/output.ts`). The margin is not told to the agent, because "LLMs count characters poorly, and a text a little too long is not worth losing a run" ([agent output](../runs/agent.md#agent-output)).
- **The fix pass already catches the rest.** When a text would be cut (over twice its limit), the agent job resumes the session once and asks the agent to shorten it ([the fix pass](../runs/agent.md#the-fix-pass)).
- **What agents do instead.** They read "up to 2000" as a hard rule. They write the output, measure it with a script, and rewrite it until it fits.

### What the live test showed (2026-11-26)

Five of the nine agents measured their texts with a script, and four rewrote them to trim:

| Run | Lengths the agent measured | What it did | Would Codeman have accepted the first? |
| --- | --- | --- | --- |
| Review, Salad vLLM, ~30 tokens/s | `summary` of 2707 | Rewrote the output 7 times, in about 6.6 minutes | Yes: up to 4000 |
| Review, Salad Ollama | `summary` of 2042, then 1628 | Trimmed it | Yes |
| Review, Salad vLLM | `summary` of 2203, then 1958 | Trimmed it | Yes |
| Code, Runpod Ollama | `commitMessage` of 1087, then 864 | Trimmed it | Yes: up to 2000 |
| Test, Salad Ollama | `summary` of 1515 | Checked it, then went on | — |

None of these texts was over twice its limit, so no trimming was needed. On a slow model, each rewrite costs minutes and budget.

## Decisions

The responsible person approved every recommendation below on 2026-11-27.

1. **What to change.** The question was whether to lower the limit to 1500, or to have the prompt state a value below the configured one.
   - (a) Lower the default to 1500: agents would trim further, and nothing else changes.
   - (b) State a value below the setting: the same, worse.
   - (c) **State the limits as targets.** Keep the values, but say that they are sizes to aim for, that the agent should not count characters or rewrite the output only to shorten it, and that Codeman asks for a shorter text if one is far too long.
   - (d) Tell the agent the margin.

   **Recommendation: (c).** The values are not the problem: Codeman already accepts twice them. The prompt's wording makes the agent spend steps on a limit that is not hard. Option (d) moves the edge the agent counts against, and agents count poorly. **Answer (2026-11-27): as recommended.**
2. **The counts.** Decisions per output and options per decision have no margin, and an output over them is invalid. Options: (a) they stay hard limits, worded as today; (b) targets too. **Recommendation: (a).** They are small whole numbers that agents get right. **Answer (2026-11-27): as recommended.**

## Steps

1. **Prompt.** Failing tests in `src/prompt.test.ts` for the new wording of `limitsText`, in the plan, the route and the routed stages' prompts: the texts' sizes as targets, the counts as limits, and the sentence on counting and rewriting. Then `src/prompt.ts`. Done when the tests pass.
   - **Done on 2026-11-27,** in `e7f55de`. The texts read "Aim for these sizes, in characters: …", followed by one shared sentence: "These sizes are targets, not hard limits: do not count characters, and do not rewrite `.codeman/output.json` only to shorten a text. If one is far too long, Codeman asks you to shorten it." The counts follow as "Limits: at most N decisions, with 2 to M options each."
2. **Fix prompt.** `fixPrompt` keeps asking for a shorter text when one would be cut, and says how long it is and the target. Done when its test passes.
   - **Done on 2026-11-27,** in `e7f55de`. A cut reads "summary has 5000 characters; the target is 2000.", and the prompt asks to "Shorten each text that is too long to about its target." Its first line is unchanged, since the end-to-end fake LLM recognizes the fix pass by it. The error for decisions over their total also names "the target", since the total is told as one.
3. **Docs.** `docs/runs/agent.md` (agent output) and `docs/settings/reference.md` (agent output limits). Done when `npm run check` passes.
   - **Done on 2026-11-27,** in `e7f55de`. `npm run check` passes except for a test that also fails on the base branch on macOS (`src/gateway/bootstrap.test.ts`, "without curl or wget, python3 downloads and checks": its `PATH` lacks `bash`).
4. **Check on real runs.** The responsible person compares the agents' logs of a few runs. Done when none rewrites its output only to trim it.
   - **Left to the responsible person.**

## Out of scope

- Changing the limits' values, the margin or the settings.
- Comment sizes on GitHub, which the limits protect.
