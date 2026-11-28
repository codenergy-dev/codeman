---
status: completed
created_at: 2026-11-27T15:05:00-03:00
updated_at: 2026-11-27T18:45:00-03:00
commit: 7cffbde
---

# Wrap up before the budget runs out

## Goal

A run that is about to spend its budget leaves its work consistent and writes its output, as one that runs out of time already does. The agent is told when its time or budget is running low, and it works in small finished steps, so a run cut short still leaves usable work.

## Context

- **Running out of time is handled.** After `agent-minutes`, Codeman stops the harness and starts a [wrap-up](../runs/agent.md#wrap-up): a new session of `wrap-up-minutes` that leaves the work consistent and writes the output with status `partial`. Review, planning and routing get no wrap-up (`wrapUpMinutesOf` in `src/steps/agent.ts`), since review commits nothing.
- **Running out of budget is not.** The wrap-up section says: "The run was stopped by its budget: No wrap-up: the run's key no longer pays for one."
  - On a pod, the gateway refuses the run's requests with `402 budget_exceeded` once the run's share of the pod's time reaches its limit (`src/gateway/gateway.ts`).
  - On OpenRouter, the key's own limit refuses them.
  - The harness then exits with an error, and nothing writes `.codeman/output.json`.
- **The agent job does not know why the harness stopped.** In the live test below, it started the [fix pass](../runs/agent.md#the-fix-pass) for a missing output, whose requests were refused too.
- **On a pod, a run's budget is time.** It also pays the pod's start while it is open ([spend](../budget/spend.md#self-hosted-runs)), which is up to 25 minutes on Salad.
- **The agent knows only its minutes.** The prompt says "You have about N minutes". It says nothing of the budget, and nothing tells the agent how much is left while it works.
- **What the harness offers.** The `Harness` interface (`src/harness/harness.ts`) builds a command that starts a session, or with `resume` sends a prompt to the last session (`opencode run --continue`). The fix pass already uses `resume`. Nothing else talks to a running session.

### What the live test showed (2026-11-26)

A review run on a pod had US$ 0.67 left of its task's budget.

1. The pod took 20.6 minutes to start, and that time counted against the run.
2. The agent then worked for 45.7 minutes at about 20 tokens per second.
3. After 60 requests, the gateway refused the next: "This run's budget is spent."
4. No `output.json` was written. The task was blocked with its budget spent, and the review's 46 minutes of findings were lost.

## Decisions

### Answered by the responsible person on 2026-11-27

1. **A reserve for the wrap-up.** Approved, as an optional setting with a default.
2. **Small steps.** The prompt asks the agent to work in small, finished steps. In the worst case, the review should ask for changes rather than an earlier stage lose its whole run.

### Answered by the responsible person on 2026-11-27, as recommended

1. **The setting.**
   - (a) `budget-reserve`, a whole percentage of the run's limit held back for the wrap-up: 10 by default, 0 to 50, with 0 turning it off. It is set in the settings files, the organization's settings and a profile, like `wrap-up-minutes`.
   - (b) An amount in USD.

   **Recommendation: (a).** A percentage holds for any budget and provider. **Answer (2026-11-27): as recommended.**
2. **How Codeman tells the agent its time or budget is low.** The options:

   | Option | How | Providers | Interrupts the agent | Harness-specific |
   | --- | --- | --- | --- | --- |
   | (a) Interrupt and resume | The agent job stops the harness at a threshold, then sends a message to the same session with `resume` | All | Yes, at most one tool call or request, which the session redoes | No: any harness with `resume` |
   | (b) The gateway adds a note | Past a threshold, the gateway adds a short system note to the next request ("Codeman: 80% of this run's budget is spent…") | Pods and Serverless only: OpenRouter's requests do not pass through a gateway | No | No |
   | (c) A harness plugin | An OpenCode plugin appends the time and budget left to each tool's output | All | No | Yes: OpenCode's plugins, a new third-party interface to audit |
   | (d) A deadline in the prompt | The prompt gives the end time in UTC, so `date` tells what is left | All | No | No |

   **Recommendation: (a) for the wrap-up and the notice, plus (d).** Option (a) is the only one that reaches every provider and harness, and the agent keeps its context, unlike today's wrap-up in a new session. Option (d) costs a sentence. Option (b) can follow for pods, where it avoids the interruption. **Answer (2026-11-27): as recommended.**
3. **Thresholds.**
   - (a) One notice at 80% of the time or the budget, whichever comes first: "finish the step you are on, update the plan's progress, write the output, then go on if you can". Then the wrap-up at `100 − budget-reserve` percent of the budget, or at `agent-minutes`.
   - (b) The wrap-up only.

   **Recommendation: (a).** **Answer (2026-11-27): as recommended.**
4. **Review's wrap-up.** Review commits nothing, so today a review cut short leaves nothing.
   - (a) Review gets a wrap-up too. It writes `changes` with what it found so far. When it found nothing yet, it writes a new review status, `partial`, with what it checked, which the next review run gets as notes.
   - (b) It always writes `changes`, which sends the task back to code even with nothing to fix.
   - (c) No wrap-up for review, as today.

   **Recommendation: (a).** **Answer (2026-11-27): as recommended.**
5. **A provisional output.**
   - (a) The prompt asks every stage to write `output.json` early, with status `partial` (review: `changes` or `partial`), and to update it as it goes. Then even a run that is killed has an output that `apply` can use.
   - (b) No.

   **Recommendation: (a).** It is the cheapest safety net, and it holds when the wrap-up fails too. **Answer (2026-11-27): as recommended.**

## Steps

1. **Third-party docs.** OpenRouter's [current API key](../web/openrouter/get-current-api-key.md) page already gives `usage` and `limit_remaining`. Save OpenCode's pages on how `run --continue` behaves after the process is stopped by SIGTERM. Done when this plan records whether a session stopped mid-request resumes with its history.
   - **Done on 2026-11-27,** in `6a7ca4c`. Saved OpenCode's `src/index.ts` (in full), and `cli/cmd/run.ts` and `session/session.ts` (in Codeman's words), at the commit already recorded, `545f51d` (OpenCode 1.18.32).
   - **Answer: yes.** OpenCode registers no handler for `SIGTERM`, so the process ends where it is. What it stored stays: `--continue` takes the session that changed last, without a parent, and adds the new prompt to its history. A tool call stopped while `pending` or `running` is replayed to the model as failed, with `[Tool execution was interrupted]`, and text still streaming may be missing ([session.ts](../web/opencode/opencode-packages-opencode-src-session-session-ts-at-545f51d.md), [message-v2.ts](../web/opencode/opencode-packages-opencode-src-session-message-v2-ts-at-545f51d.md)). So an interruption costs at most the request or tool call in flight, as decision 2 assumed.
2. **Measure what is left while the agent works.** A watcher in the agent job reads, every 30 seconds:
   - on a pod or Serverless, the run's spend and limit from its gateway, with the run's token;
   - on OpenRouter, the key's usage and limit (`GET /api/v1/key`, with the run's key);
   - the time left of `agent-minutes`.

   Tests with fake clocks and fakes of both sources. Done when they pass.
   - **Done on 2026-11-27,** in `2cf50cf`. `Watch` in `src/watch.ts` decides the notice and the wrap-up from the time and the spend; `AgentAccess.spend` reads the spend for each provider.
   - **Design choice: how the agent job reads a pod run's spend.** A new gateway route, `GET /run`, takes the run's own token, the credential the agent already holds, and answers `{ cost, limit, spent }`. It gives no new credential to anyone, changes no limit, reaches no engine, and is not counted as the agent's activity, so a silent run still stops. The Serverless gateway in the agent job answers it on the loopback.
   - **Design choice: OpenRouter.** `GET /api/v1/key` with the run's key: `usage` against `limit`, and `limit_remaining <= 0` for a refusal. A key without a limit cannot tell.
   - **Compatibility.** Pods download `dist/gateway.js` from the commit of the `open-key` that creates them, and their pod settings include its SHA-256, so a run never joins a pod with another gateway ([pods](../inference/pods.md)). A gateway from before `GET /run`, such as the one an older Codeman image bundles when a `pod-image` input names it, answers 404: the watch then logs it once and keeps to the time alone. A read that fails is logged once and tried again.
   - Reads take at most 10 seconds and 64 KB, as the pod's gateway is reached through a public proxy.
3. **The setting.** Failing tests in `src/settings.test.ts` for decision 1: default, bounds, 0 and where it may be set. Then `src/settings.ts` and `templates/settings.yml`. Done when the tests pass.
   - **Done on 2026-11-27,** in `6f8e966`. `budget-reserve` takes the bounds of `LIMIT_BOUNDS` (1 to 50) and 0 as in `ZERO_MEANS`, and joins `PROFILE_RUNS`, so the settings files, the organization's settings and a profile set it, as `wrap-up-minutes`. Neither a command nor a workflow input sets it. `templates/settings.yml` only gains a commented line, so the template version stays.
4. **Notice and wrap-up.** Following decisions 2 to 4:
   - At the notice threshold, the agent job interrupts the harness and resumes the session with the notice.
   - At the reserve, it interrupts it and resumes with the wrap-up prompt, adapted to say why: time or budget.
   - Today's wrap-up after a timeout uses the same session when the harness supports `resume`.
   - Review gets its wrap-up and, with decision 4 (a), its `partial` status in `src/output.ts`, `apply` and the task's record.
   - The gateway's hard limit stays the run's limit, so the wrap-up spends the reserve and nothing more.

   Tests in `src/steps/agent.test.ts` (new) or `src/steps/flow.test.ts`. Done when they pass.
   - **Notice and wrap-up done on 2026-11-27,** in `4538115`. `superviseAgent` in `src/steps/supervise.ts` runs the harness, the notice, the fix pass and the wrap-up; its tests, with a fake harness and a real `Watch`, are in `src/steps/supervise.test.ts`, as the job's own steps need the sandbox. `runAsAgent` takes an `interrupt` signal, and `Harness.resumes` says whether a harness continues a stopped session (OpenCode does, step 1).
   - **Design choices.** The watch checks at once, then every 30 seconds. A run already past the notice when the agent starts gets it with its first prompt instead of an interruption, and one already at the reserve goes straight to a wrap-up in a new session. Planning and routing get the notice but no wrap-up, so their reserve does not apply, nor does it with `wrap-up-minutes: 0`. A notice during the fix pass is given the same way. A fix pass that reaches the reserve goes to the wrap-up; one that fails keeps the first outcome, as before.
   - A sandbox test, which CI runs on Linux, checks that the interruption stops the agent without ending its run; it passed in a `node:24` container (added after the plan's completion, with this note).
   - **Fixed in `2022adc`:** a reserve the watch sees just as the agent ends on its own skips the fix pass, and the agent's outcome stands.
   - **Design choice: a harness that cannot resume.** It gets no notice, since stopping it would lose its session. At the reserve, it is stopped and wrapped up in a new session, which reads the task file, as the time's wrap-up did before.
   - **Design choice: the wrap-up's time.** A budget wrap-up gets `wrap-up-minutes`, like a time wrap-up. It starts within `agent-minutes`, so the `agent` job's timeout, `agent-minutes` plus `wrap-up-minutes` plus 10, still covers it, and the templates do not change.
   - **Review's `partial` done on 2026-11-27,** in `ffb942f`. Review now gets the wrap-up, whose prompt asks for `changes` with what it found, else `partial` with what it checked. `apply` keeps review's `partial` summary as the record's `handoff`, the notes of the next review run, and the task stays in review, as an unfinished run in a row. Review's wrap-up status stands: unlike the other stages', it is not read as out of time.
   - **E2E.** The fake model tells the notice and a resumed wrap-up from their prompts' first sentence; a round may script `notice:` steps, and without them its own steps go on. `failures/agent-timeout` now expects the notice and a wrap-up in the same session. Two new scenarios, in `cdfc576`: `budgets/wrap-up-at-the-reserve-on-a-pod` (a code run on a pod stopped at its reserve, wrapped up and committed out of budget) and `budgets/notice-and-review-partial` (review on OpenRouter gets the notice, then the wrap-up, reports `partial`, and its next run gets the notes).
5. **A stop by budget is known.** When the gateway or OpenRouter refused for budget, the agent job logs it, skips the fix pass, and the manifest says so. `apply`'s run comment then says "The run's budget ran out" instead of "The agent did not write output.json". Done when tested.
   - **Done on 2026-11-27,** in `8a1541b`. After the agent, the job reads the spend once more: when the provider refuses the run (the gateway's `spent`, or OpenRouter's `limit_remaining` at 0), it logs it, skips the fix pass, fails the job with "The run's budget is spent.", and writes `budget: "spent"` in the manifest; a run wrapped up at the reserve writes `budget: "reserve"`. `apply` then reports the new outcome "out of budget": "The run's budget ran out. Its work so far is committed." without an output, or with a `partial` one the agent wrote before; "The run's budget ran low. A wrap-up left its work consistent, and it is committed." after a budget wrap-up, whatever it reports but `blocked`, as after a time wrap-up.
   - OpenRouter may count a key's usage after its requests ([refreshing earlier runs](../inference/openrouter.md#refreshing-earlier-runs)), so a refusal it does not show yet still reads as "The agent did not write output.json.".
6. **Prompt.** In `src/prompt.ts`:
   - extend `PROGRESS_RULE` with small, finished steps, each verified before the next, with `partial` preferred to attempting everything at once;
   - the provisional output of decision 5;
   - the deadline in UTC of decision 2 (d);
   - one sentence on the notice and the wrap-up.

   Tests in `src/prompt.test.ts`. Done when they pass.
   - **Done on 2026-11-27,** in `6d764c8`. The agent job fixes the deadline when it writes the task file, and the harness's time ends there.
   - **Design choice: the provisional output.** Only the routed stages are asked for one: `apply` reads a planning or routing output only from a run that finished, so theirs would never be used. Planning and routing get the deadline and the sentence on the notice, which asks them to write their output as it is.
   - Review gets its own rule for small steps: it adds what it checked and found to its output as it goes.
7. **Docs.** `docs/runs/agent.md` (time limit, wrap-up, fix pass), `docs/settings/reference.md` (agent time), `docs/budget/budget.md`, `docs/tasks/stages.md` for review's `partial`, and an entry in `docs/installation/upgrading.md` if the templates change. Done when `npm run check` passes.
   - **Done on 2026-11-27,** with each change and in `78029ae`. `docs/runs/agent.md` gains the watch and the notice, and its wrap-up covers the budget and review; `docs/budget/budget.md` a section on a run whose budget runs low; `docs/inference/self-hosted.md` the gateway's `GET /run`; `docs/security/secrets.md` the step's use of the run's credential; `docs/tasks/stages.md` review's `partial`, small steps and the provisional output.
   - The templates do not change, so the template version stays. `docs/installation/upgrading.md` still gets an entry, "Runs wrap up before their budget runs out", as runs now end at the reserve and review has a new status.
8. **Check on a real run.** The responsible person runs a task with a small `task-budget` on a pod and on OpenRouter. Done when both runs show the notice, the wrap-up and a committed `partial`.
   - **Left to the responsible person.** Also the E2E workflow (`check: suite`) with the scenarios below, which this plan changed or added and no one has run:
     - `budgets/wrap-up-at-the-reserve-on-a-pod` and `budgets/notice-and-review-partial` (new);
     - `failures/agent-timeout` (the notice, and the wrap-up in the same session);
     - `budgets/spent-run-gets-402` and `budgets/shared-pod-402` (planning gets the notice, and no fix pass after a refusal);
     - `failures/invalid-output-fix-pass`, `failures/clones-inside-tree` and `security/workflow-staged` (the fix pass, now in `superviseAgent`).

## Out of scope

- Raising budgets automatically.
- Splitting a stage into several runs on Codeman's side. The agent decides its steps; the prompt only asks for small ones.
- What counts against a pod run's budget while the pod starts: see the [plan for counting Salad pods as Salad bills them](2026-11-27-count-salad-pods-as-salad-bills-them.md).
