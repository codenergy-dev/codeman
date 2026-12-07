---
status: completed
created_at: 2026-12-07T17:30:00-03:00
updated_at: 2026-12-07T18:05:00-03:00
commit: 203c1a2
---

# Profiles by team size

## Goal

A profile can say how many stages a node runs at once for it to apply, with `min-stages` and `max-stages`. A maintainer then serves small teams on a cheaper GPU and larger teams on a larger one, without listing teams by name.

```yaml
profiles:
  - name: small-gpu          # single stages, and a merge agent with 1 or 2 members
    max-stages: 3
    provider: runpod-pod
    gpu: "NVIDIA RTX A6000"
    model: qwen3-coder:30b
  - name: big-gpu            # a merge agent with 3 members or more
    min-stages: 4
    provider: runpod-pod
    gpu: "NVIDIA RTX PRO 6000 Blackwell Server Edition"
    model: qwen3-coder:30b
```

## Context

- A [team](../tasks/teams.md) is one node that runs several stages at once, each by its own agent (a member), next to a merge agent. On a pod, the agents whose stages resolve to the same profile share one pod and the task's one seat ([seats, keys and time](../tasks/teams.md#seats-keys-and-time)). So the GPU's load grows with the team's size, while the profile is chosen by stage alone.
- A profile's conditions today are `stages` (which stages) and `tasks`, `min-tasks`, `max-tasks` (the batch's count) ([conditions](../settings/profiles.md#conditions)). None says how many agents a node runs at once.
- `team-start` computes the members that work in the round (`roundMembers` in `src/steps/team.ts`) before it admits any agent (`admitTeam`, then `admitMembers` in `src/admission.ts`). The count is therefore known, and exact, where the profiles are chosen. It is no prediction.
- `select` admits the first node of a leg only when it is a single stage; a team's agents are always admitted by the team's own `start` (`src/steps/select.ts`). A single-stage node runs one agent.
- The merge agent is a stage like any other for the profiles: `admitTeam` resolves its offers by the stage `merge`, so a profile serves it when its `stages` lists `merge`, or when it has no `stages` (`applies` in `src/settings.ts`). It joins the members' pod only when it resolves to the same profile. Nothing places it implicitly.
- Offers come from `servedCounts(layers, stage)` (`src/settings.ts`), which tries every batch count against `applies(profile, run)`. A second count is one more input to both.
- Adding settings keys changes the settings format, a public interface: this plan needs review before work starts.

## Decisions

The maintainer accepted every recommendation on 2026-12-07: 1B, 2A, 3A, 4A and 5A.

1. **What the count is.**
   - A. The stages the node runs in this run: 1 for a single-stage node; for a team, the members that work in this round, after the route's choice and the members that rest (`roundMembers`). The merge agent is not counted.
   - B. As A, plus the merge agent: 1 for a single-stage node, members + 1 for a team.
   - C. The team's declared members, whatever works in this round.
   - **Recommendation: B** (revised from A on 2026-12-07). The merge agent is a stage that `stages` names like the others, so `min-stages` and `max-stages` count it too: every stage a profile can list is counted, and the count is the agents the node runs at once. Like A, it follows the real load: a team resumed for one member left counts 2. The count belongs to the node, wherever each agent goes: a merge agent served by another profile still counts.
2. **The settings' names.**
   - A. `min-stages` and `max-stages`, beside `stages`. `stages` says which, `min-stages` and `max-stages` how many.
   - B. `min-members` and `max-members`, after the team's term, with a single-stage node counting as 1 member.
   - C. As A, plus an exact `stage-count`, mirroring `tasks`.
   - **Recommendation: A.** The maintainer's own naming, and it reads the same for a single node and a team. `min-stages` equal to `max-stages` covers an exact count, so C adds a key for nothing.
3. **The merge agent's count.**
   - A. The merge agent is resolved with the team's count, as the members are: a profile with `min-stages: 4` that lists `merge` in its `stages` serves it beside 3 members, and the agents join one pod.
   - B. The merge agent is always resolved with a count of 1.
   - **Recommendation: A.** With B, a `big-gpu` profile could never serve the merge agent of the team it serves, and the team would open a second pod for it. Which profile serves it stays explicit, as today: its `stages` lists `merge`, or it has no `stages`.
4. **When no settings serve the count.** With `max-stages: 3` and nothing for 4, the agents of a team of 3 members find no offer.
   - A. `team-start` blocks the task, naming the stages and the count, as `select` blocks a task whose stage nothing serves; `/codeman continue` after fixing the settings resumes it.
   - B. The members wait for a later run, as a member without a seat does.
   - **Recommendation: A.** Waiting would last forever: no run changes the settings. `select` also warns, from the pipeline, when a team's declared size has no profile and no top-level model to serve it.
5. **The pod's parallel requests.** A pod's default `num-parallel` (Ollama) or `max-num-seqs` (vLLM) comes from the profile's task counts (`mostTasks`), not from its agents.
   - A. Unchanged: the maintainer sets them in the profile, as [calibrating a pod for a team](../tasks/teams.md#calibrating-a-pod-for-a-team) already says.
   - B. With `max-stages`, the default becomes the most tasks times `max-stages`.
   - **Recommendation: A** in this plan. B changes the batch key and the context each request keeps, on every pod profile that sets `max-stages`. That is a separate decision, best made once the run comment's queue times show the need.

## Steps

1. **Plan.** This file. Done: reviewed, and its decisions answered on 2026-12-07.
2. **Settings.** `min-stages` and `max-stages` in `CONDITION_NAMES`, whole numbers from 1 to 10, parsed as the task counts are, with an error when `min-stages` is above `max-stages`, and the top-level error for a condition outside a profile (`src/settings.ts`). `RunConditions` gains the stage count, 1 by default; `applies` checks it. Done when `src/settings.test.ts` covers parsing, the errors and `applies`.
3. **Offers.** `servedCounts` takes the stage count, 1 by default, so `select`, a single node's `start` and the board are unchanged. Done when the existing tests pass unchanged.
4. **Team admission.** `admitTeam` resolves each agent's offers, the merge agent's included, with the round's count: its members that work, plus the merge agent (decisions 1 and 3), and `team-start` blocks the task when an agent has no offer at all (decision 4), with a panel message in `src/i18n/en.ts` and `src/i18n/pt-BR.ts`. Done when `src/steps/team.test.ts` covers 2 members on one profile, 3 on another, a round resumed with 1 member (a count of 2), a merge agent served by another profile, and the block.
5. **`select`'s warning.** When a team's declared members, or the most a dynamic team may run, have no settings that serve them at that count, `select` warns as it does for a profile that names a stage without a node. Done when `src/steps/select.test.ts` covers it.
6. **Docs.** `docs/settings/profiles.md` (the conditions table, and an example of a small and a large GPU), `docs/tasks/teams.md` (seats, keys and time), `docs/glossary.md` (profile condition), the comment in `templates/settings.yml`, and an entry in `docs/installation/upgrading.md`: a repository on an older commit stops at `min-stages` in shared settings. Done when they match the code.
7. **Tests.** A flow test of a dynamic team whose route chooses 2 stages, then 3, on two pod profiles. Whether an e2e scenario is added, and whether and where it runs, is the maintainer's decision.
8. **Build.** `dist/` rebuilt; `npm run lint`, `npm run typecheck` and `npm test` pass.
9. **Complete.** Set `completed`. Done on 2026-12-07.

## Out of scope

- Deriving a pod's parallel requests from its stage counts (decision 5).
- Counting the stages a run's leg goes through one after another: those run one at a time and admit their profiles one by one.
- Changing the run's cap (`tasksPerRun`), which stays a count of tasks.

## Progress

- Steps 2 to 8 are done, committed as `97c3207`, which the upgrading entry names, on the branch `features/profiles-by-team-size`. `npm run lint`, `npm run typecheck`, `npm test` (1472 passed, 10 skipped) and `npm run build` pass.
- Three details the steps did not foresee:
  - `select` will read a team's round, and `team.ts` imports `start.ts`, which imports `select.ts`. `roundMembers` moved from `src/steps/team.ts` to `src/rounds.ts`, beside the new `unservedAgent`, so that `select` does not import a step.
  - Decision 4: `team-start` has no way to write the panel. It does not start the team when an agent has no settings at the team's count, logs why, and stops the leg; the next run's `select` sees the same round and blocks the task with the panel message. The maintainer sees the same outcome, one run later and at no cost.
  - Step 7: the tests use a static team whose route chooses 2 or all 3 of its members, which goes through `roundMembers` as a dynamic team does. The resumed round is a unit test of `unservedAgent` in `src/steps/team.test.ts`. No e2e scenario is added: the fakes cover admission, and the change adds no job and no workflow input.
