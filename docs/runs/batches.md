# Batches across repositories

This page says how tasks of several repositories, and of several organizations, run together on one pod.

A profile's [count](../glossary.md#count) (`tasks`, `min-tasks`, `max-tasks`) is the size of a [batch](../glossary.md#batch): the tasks that run at once with the same resolved settings.

- On a pod, a batch may take tasks of several repositories, and of several organizations of a [pool of organizations](../glossary.md#pool-of-organizations).
- For example, 2 tasks ready in one repository and 2 in another form a batch of 4 on one GPU. Each runs in its own repository's workflow, and counts against its own organization's budget.
- On OpenRouter and Serverless, a batch is the tasks of one run that take the profile.

The choice was made in the [plan for GPU batches across repositories](../plans/2026-10-13-gpu-batches-across-repositories.md).

> [!NOTE]
> GitHub stays the source of truth of tasks. The [board](../glossary.md#board) and the batches, in [Codeman's store](../backend/data-layout.md), are an index: at worst an inconsistency makes a batch smaller; it never runs a task that should not run.

## Terms

| Term | Meaning on this page |
| --- | --- |
| Offer | A count at which a profile serves a ready task, with the profile and the settings key that serve it there |
| Settings key | A key of the settings that serve a task at a count. It is not an OpenRouter key. |
| Board | The pool's index of ready tasks that a pod profile could serve, one snapshot per repository |
| [Reservation](../glossary.md#reservation) | A task that another repository's batch reserved for this repository's next run |

## Pools

A pool is a closed list of organizations that share the board, the batches, the [pod registry](../inference/pods.md) and the [GPU accounts](../glossary.md#gpu-account), on Runpod or Salad. Without the `pool` setting, an organization is a pool alone.

- `pool` is set only in the organization's settings (`CODEMAN_SETTINGS`), as a list of 1 to 10 logins that includes the organization itself: `pool: [organization-a, organization-b]`. Anywhere else, or without the organization, it stops the run.
- The pool's ID is its members' logins, lowercase, sorted, joined by `+`: `organization-a+organization-b`. Alone, it is the organization's login.
- A pool shares each GPU account it uses: a pod's admin token derives from the account's key, so only that key's jobs can join or end it. Each organization keeps its own budgets.
- Codeman never lists the App's installations: it mints tokens only for owners its pool names and that agree on it.

### The handshake

- Each `select` writes the pool it declares on its organization's document (`organizations/{owner}`: `pool`, `members`, `declaredAt`).
- It batches with another member only when that member's document declares the same pool.
- Otherwise it warns once per run, such as "Organization organization-b declares pool `organization-b`, not `organization-a+organization-b`: its repositories are not batched with this one's."
- Neither side can pull the other in.

## The board

Each `select` rewrites its repository's snapshot whole (`pools/{pool}/board/{owner%2Fname}`), in one transaction with the batches and its repository's [claims](runs-and-jobs.md#claims). The snapshot holds:

- its ready tasks that a pod profile could serve, in its own order of priority;
- for each task, its stage, the issue's last update, `since` (when the board first listed it ready, carried from the previous snapshot), and its offers;
- `expiresAt`, 25 hours later. The daily schedule rewrites it, and the `issues` triggers rewrite it whenever the `codeman` label changes or a task closes or reopens.

The tasks the run starts, those another run claims, and those no pod serves, are left out. So no other repository's batch reserves a task that a run works on.

## Forming batches

After honoring its reservations (below), a `select` forms every batch that the board of the members that agree completes, whether its own tasks are in it or not:

1. **Candidates.** Its own ready tasks, read from GitHub this run, except those it just honored and those another run claims; and the other snapshots' tasks that no unexpired batch holds. A task that an earlier run of the repository started is a candidate again for its next stage, even while that batch has not expired, once that run's jobs ended its claim.
2. **Priority.** Oldest `since` first, then by repository, then by each repository's own order (planning before stages).
3. **Forming.** In that order, the first task that some offer completes takes the first such offer, by its profile's place in the list and then its largest count n, with the first n tasks offering the same count and settings key; then the next ([which applies](../settings/profiles.md#which-applies)). A count on OpenRouter or Serverless is completed only by the forming repository's own tasks. Offers from snapshots of older versions have no place, and keep the largest count first. When that offer would need a new pod, and a later profile's live pods have the seats, that later profile takes the task ([warm pods first](../settings/profiles.md#warm-pods-first)), unless the organization sets `warm-pods: in-order`.
4. **Limits.**
   - The run's own tasks fit in the run's cap, after the tasks without an agent and the reserved ones.
   - Another repository's reserved tasks are at most 10.
   - A batch of n takes n free seats of its key: on a pod, the room of its key's live pods, and the pods its [concurrency](../settings/profiles.md#concurrency) still allows; on OpenRouter and Serverless, its open runs' places. Each offer on the board carries its profile's cap.
   - A live pod whose [leases](../inference/pods.md#leases) all expired counts neither as a seat nor as a pod: the next `open-key`'s sweep ends it.
   - A pod key whose provider had [no room](../inference/pods.md#no-room) in the last 15 minutes has only its live pods' room.
5. **Documents.** Each batch on a pod gets `pools/{pool}/batches/{run}-{attempt}-{n}`: its count, settings key and profile, who formed it, `expiresAt` 30 minutes later, and each task as `started` (the forming repository's) or `reserved` (the others').

`select`'s log says why each batch's first task passed over the profiles, or the top level, tried before its own: one line each, after the batch's "Formed batch" line on a pod, with the reason at the smallest count it tried. A larger count of the batch's own profile is not listed: a smaller batch is not a [fallback](../settings/profiles.md#fallback).

| Reason | Line |
| --- | --- |
| No free seat | "acme/app#4 skipped profile `salad-vllm` at 1 task(s): its 1 instance(s) are busy (`concurrency`)." |
| Some free seats, too few | "… at 2 task(s): its 1 instance(s) have 1 free seat(s), short of 2 (`concurrency`)." |
| Set aside | "… at 1 task(s): its provider had no room for a pod, and is set aside until 2026-11-26T19:40:00.000Z." |
| Too few ready tasks | "… at 3 task(s): 1 is ready." |
| The run's cap | "… at 2 task(s): this run has 1 place(s) left (`max-tasks`)." |
| Another repository's reserved tasks | "… at 2 task(s): acme/web may take 0 more task(s) in batches now." |
| A later profile's warm pod comes first | "… at 1 task(s): profile `runpod` has a warm pod with a free seat, which comes before a new pod (`warm-pods`)." |

A batch that went to a warm pod adds a line: "acme/app#4 chose the warm pod abc123 of profile `runpod` rather than creating one for profile `salad`."

A task that no offer completes waits, with the reason of the profile it prefers. Its panel says how many are ready, and where: "Waiting for 4 tasks ready for profile `parallel-tasks`; 3 are, in 2 repositories." A task whose batch would complete, but whose key has no free seat, waits for one: "Waiting for profile `parallel-tasks`: its one instance is busy, as many as its `concurrency` allows."

```mermaid
sequenceDiagram
  participant SA as select of repository A
  participant DB as The pool in the store
  participant DJ as dispatch of A
  participant SB as select of repository B
  participant KA as open-key of A
  participant KB as open-key of B
  participant Pod as Pod

  SA->>DB: handshake, then the members' declarations
  SA->>DB: one transaction, honors A's reservations, forms batches, rewrites A's snapshot
  DB-->>SA: a batch with A's task started and B's task reserved
  SA->>DJ: dispatches, with B
  DJ->>SB: starts codeman.yml on B's default branch
  KA->>Pod: as the batch's first task, creates the pod, which records the batch
  SB->>DB: B's task still ready with the batch's count and settings key, so started
  KB->>Pod: joins the batch's pod
  Note over DB: after 30 minutes, tasks still reserved return to the board
```

### A later node of a run

A task's run goes through several nodes of its pipeline ([several stages per run](../tasks/pipeline.md#several-stages-per-run)). `select` admits the first node with its batches; a node due later is admitted by its own `start`, alone, with the same rules and the same reads of seats ([`src/admission.ts`](../../src/admission.ts)):

- an offer of a count of 1 takes a free seat of its key: a live pod's, or one its `concurrency` allows;
- an offer of a larger count takes only a free seat of a live pod of its key: a task arriving mid-run never forms a batch alone;
- the offers are tried in the profiles' order, and `warm-pods: first` holds as for a batch.

Its log names each profile it passed over and why, as `select`'s lines do:

```text
#12's code node skipped profile `coder` at 1 task(s): its 1 instance(s) are busy (`concurrency`).
#12's leg stops before its code node, which no seat admits now; the next run resumes it there.
```

When no offer has a seat, the task goes back on the board, with the pod offers of that stage, and the next run's `select` forms its batch, or makes it wait in view.

A [team](../tasks/teams.md#seats-keys-and-time) admits each of its agents this way, one after another, the merge agent first. A task holds one seat of a profile however many of its agents the profile serves: the first agent on a profile takes the seat, and the others join it, as they join a pod where the task already holds one. A member without a seat waits for a later run while the others work; without a seat for the merge agent, the leg stops before the team.

## Reservations

- A reservation belongs to the repository, not to the dispatched run: whichever `select` of that repository comes first honors it.
- That `select` checks each reserved task against GitHub: still ready, with the batch's count and settings key among its offers, and claimed by no other run.
- It starts those (`started`), resolving their profile with the batch's count. It drops the others (`dropped`), which releases their seat on the pod.
- It starts at most 10 reserved tasks, and drops the rest.
- After 30 minutes, a batch's tasks still `reserved` return to the board, and the batch runs smaller.

## Waking the other repositories

`select` outputs `dispatches`: one entry per other repository with tasks in a batch it formed, only for owners in the pool that agree. The `dispatch` job runs one leg for each entry:

1. It mints a token for that owner, limited to that repository, with `actions: write` and `metadata: read`.
2. It logs whether that repository's `codeman-select` group is busy.
3. It reads the repository's default branch from the REST repository, which `metadata: read` allows.
4. It starts the target's `codeman.yml` on that branch with `workflow_dispatch`, with the batch IDs as its `batch` input, which the started run only logs.

> [!NOTE]
> The dispatch passes the branch to `gh workflow run` as `--ref`. Without it, gh reads the branch through GraphQL's `defaultBranchRef`, which this token cannot: "Resource not accessible by integration (repository.defaultBranchRef)".

The dispatched run's `select` waits in that repository's `codeman-select` group like any other, or replaces the one pending there: either way, a `select` of that repository comes after the dispatch, and honors the reservation.

> [!IMPORTANT]
> A dispatch always starts the target's `codeman.yml` on its default branch, the only workflow Workload Identity admits. The token may start any of the target's workflows, so nothing on the board, which any member's run may write, chooses what a dispatch starts.

A dispatch can be refused: the App is not installed on the repository, its permission is not approved, the installation is suspended, or the workflow is missing or disabled. Then:

- its leg fails, visibly in the forming run;
- the reservation expires after 30 minutes;
- the forming repository's tasks run on their pod meanwhile.

## Handing a pod over

A pod that served a run is handed over to the pool's ready tasks rather than terminated, when a batch on its key would take them now ([decision 1 of the plan for keeping pods only for runs that will use them](../plans/2026-11-27-keep-pods-only-for-runs-that-will-use-them.md)):

1. `release-pod` would end the pod: the task does not go on, or goes on to a node that cannot use the pod ([keeping](../inference/pods.md#keeping)), and no other unexpired lease holds it.
2. It reads the board as a `select` would: the snapshots of the members that agree, without the tasks an unexpired batch holds or a run [claims](runs-and-jobs.md#claims). It forms batches with the seats of the registry's live pods, this one included, and the organization's `warm-pods`.
3. When a batch forms on the pod's key, the pod stays, under a [pool keep lease](../inference/pods.md#leases) of 15 minutes, and `release-pod` outputs `handed-over: true`. Otherwise it terminates the pod, as before.
4. The task's `next-run` starts its own repository's `codeman.yml`, even while the task's leg goes on in this run. Its `select` forms the batch: it starts its own repository's tasks, and reserves the others', which its `dispatch` job wakes ([waking the other repositories](#waking-the-other-repositories)).

No job gets a new token: `release-pod` keeps its secrets and `id-token: write` only, and `next-run` its `actions: write` only.

## On the pod

- The tasks of a batch carry its ID to `open-key`, and the pod the first of them creates records it.
- A pod takes runs only while its unexpired run leases, plus the tasks its batch reserved that have not joined, are fewer than its parallel requests.
- A task of its batch always joins it.
- A task that finds every pod of its settings full creates another ([pods](../inference/pods.md#shared-pods)).
