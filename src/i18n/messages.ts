import type { AttachmentProblem } from "../attachments.ts";
import type { PodTime } from "../gateway/usage.ts";
import type { ProviderName } from "../inference/providers.ts";
import type { DropReason } from "../policy.ts";
import type { CommandProblem } from "../problems.ts";
import type { Stage } from "../stages.ts";
import type { State } from "../state.ts";
import type { MissingTools } from "../tools/agent.ts";

/** How a run ended. */
export type RunOutcome =
  | "done"
  | "skipped"
  | "partial"
  | "blocked"
  | "awaiting-workflow"
  | "decisions"
  | "changes"
  | "out-of-time"
  | "out-of-budget"
  | "failed";

/** Why the agent's changes were not committed on a task branch that moved during the run. */
export type BranchMoved =
  /** The new commits change some of the paths the run changed. */
  | { kind: "conflict"; paths: string[] }
  /** The branch moved again while apply committed on its new head. */
  | { kind: "moved-again" }
  /** The branch was rewritten, or the platform could not list what the new commits change. */
  | { kind: "not-compared" };

/**
 * Every fixed text Codeman writes on issues and pull requests. Each catalog implements all of
 * them, so the type checker finds a missing one. Texts are trusted Markdown: they may hold
 * commands and links. Values in `${}` that come from users or the agent are made inert by the
 * caller.
 */
export interface Messages {
  /** The locale for numbers, such as `en-US`. */
  locale: string;

  // Formatting.
  money(amount: number): string;
  /** A token count, compact: `45.7K`. */
  tokens(count: number): string;
  /** With a third decimal: runs often cost less than a cent. */
  cost(amount: number): string;
  /** Tokens per second, with one decimal. */
  rate(perSecond: number): string;
  /** An ISO timestamp, in UTC. */
  dateTime(iso: string): string;
  /** "X of Y", for amounts. */
  of(part: string, whole: string): string;

  // Stages and runs.
  /** A stage's name, as the spend table and the lists of routed stages show it. */
  stage(stage: Stage): string;
  /** What a run worked on and how it ended, such as "Design stage: skipped". */
  runTitle(run: {
    action: "plan" | "route" | "implement" | "record" | "accept";
    stage?: Stage | undefined;
    revised: boolean;
    outcome?: RunOutcome | undefined;
  }): string;

  // Status comment (the task's panel).
  heading(state: State | "new"): string;
  plan: string;
  pullRequest: string;
  decisions: string;
  recommended: string;
  chosenBy(by: string): string;
  answeredBy(by: string, text: string): string;
  howToAnswer: string;
  /** The status comment's link to the decisions comment. */
  decisionsLink(pending: number): string;
  /** The decisions comment of a task whose plan has no decisions now. */
  noDecisions: string;
  /** Decisions left out of the decisions comment, to fit the platform's comment size. */
  decisionsOmitted(count: number): string;
  /** Parts of the panel left out, to fit the platform's comment size. */
  panelCut: string;
  workflowsToReview: string;
  workflowsHelp: string;
  /** Pages under `docs/web/` fetched more than `days` days ago. */
  oldDocs: string;
  oldDocsHelp(days: number): string;
  daysOld(days: number): string;
  /** A page whose `updated_at` cannot be read. */
  noDate: string;
  morePages(count: number): string;
  spending: string;
  spent(cost: { run?: string | undefined; task: string; budget: string }): string;
  /** With an empty `model`, as for a task that has none, the footer leaves it out. */
  panelFooter(model: string, runUrl: string, reportUrl: string | undefined): string;

  /** For a labeled issue that a maintainer did not open. */
  refusedHeading: string;
  refused: string;

  // Run comments.
  nextStepLabel: string;
  /** What comes after a run that left the task in `state`. */
  nextStep(state: State | "new"): string;
  report: string;
  problems: string;
  /** The heading of the repository's hooks in a run comment. */
  hooksHeading: string;
  /** How a hook ended: its phase, outcome, exit code and seconds. */
  hookResult: (
    phase: "before" | "after",
    outcome: "passed" | "failed" | "timed-out",
    exitCode: number | null,
    seconds: number,
  ) => string;
  costHeading: string;
  /** With an empty `model`, as for a run without an agent and without one, it is left out. */
  runFooter(model: string, spent: string | undefined, runUrl: string): string;

  // Spend table.
  tableHeader: readonly [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  /** The provider column: the provider's name, as people read it. */
  provider(provider: ProviderName): string;
  /** A note under the table: how a run's cost is measured on `provider`. */
  spendNote(provider: ProviderName): string;
  /**
   * A note under the table: what the pod runs' time went to, summed over the task's runs or for
   * the one run of a run comment; `duration` formats milliseconds.
   */
  podTimeNote(scope: "task" | "run", time: PodTime, duration: (ms: number) => string): string;
  /**
   * A line of a team agent's section: its pod run's figures, as `podTimeNote` gives a run's.
   */
  teamPodTime(time: PodTime, duration: (ms: number) => string): string;
  /** The note under the table after those: how Codeman's ledger counts the month. */
  monthNote: string;
  earlierRuns(runs: number): string;
  /** The label of the row that totals every run of the task. */
  totalRow(runs: number): string;
  runsWithoutRow: string;

  // Pull request.
  fullPlan: string;
  changes: string;
  squashMessage: string;
  pullRequestFooter(spent: string | undefined, runUrl: string): string;
  draftSummary: string;
  readySummary(code: string | undefined, test: string | undefined): string;
  reviewHeading: string;
  reviewChanges: string;
  run: string;

  // Start of a run.
  startPlan(revising: boolean): string;
  startStage(stage: Stage): string;
  /**
   * Where the instructions of a stage came from: Codeman's built-in, the repository's file, or a
   * node's `instructions`. `file` and `base` are rendered paths with their blob SHAs.
   */
  instructionsFrom(
    kind: "built-in" | "repository" | "explicit",
    file: string,
    base: string | undefined,
  ): string;
  startRoute: string;
  startWithWorkflowResults: string;
  startWithChanges: string;
  startContinue: string;

  // How to go on.
  continueHint: string;
  /** After a stage's agent reported `blocked`, often over a request the plan does not cover. */
  stageBlockedHint: string;
  replanHint: string;
  removeLabelHint: string;

  // Picking the tasks (the plan for profiles that pick the tasks).
  /** A task that a profile serves only with `tasks` tasks in the run, of which `ready` are. */
  /**
   * A task that waits for a batch: the count, the profile, and how many ready tasks that count
   * serves, in how many of the pool's repositories; and how many other profiles, or the top
   * level, could serve it after that one and cannot now either.
   */
  waitingForTasks(
    tasks: number,
    profile: string,
    ready: number,
    repositories: number,
    others?: number,
  ): string;
  /**
   * A task that waits for a seat: every instance of its profile (undefined: the top level) is
   * busy, as many as its `concurrency` allows; and how many others cannot serve it now either.
   */
  waitingForInstances(profile: string | undefined, instances: number, others?: number): string;
  /**
   * A task that waits because the provider of its profile (undefined: the top level) had no room
   * for a pod, until an ISO time; and how many others cannot serve it now either.
   */
  waitingForRoom(profile: string | undefined, until: string, others?: number): string;
  /** A task whose stage no profile, nor the top level, serves at any count. */
  /** A record from before the pipeline, which Codeman does not read. */
  olderRecord: string;
  /** The repository's pipeline cannot run: its problems, each naming a file and a line. */
  pipelineInvalid(errors: readonly string[]): string;

  noSettingsForStage(stage: Stage): string;
  /**
   * No settings serve a team's agent (`merge` for the merge agent) with the stages the team runs at
   * once (decision 4 of the plan for profiles by team size).
   */
  noSettingsForTeam(team: string, stage: Stage, count: number): string;

  // Keys and budget.
  noKey: string;
  /** A provider the settings name has no secret in the workflow; the reason follows. */
  missingCredentials: string;
  taskBudgetSpent(spent: string, budget: string, minimum: string): string;
  monthlyBudgetReached(used: string, budget: string, limit: string): string;
  organizationBudgetReached(used: string, budget: string, limit: string): string;
  /** A run refused because its profile (undefined: the top level) ran all its instances. */
  concurrencyReached(profile: string | undefined, instances: number): string;
  /**
   * A run refused because the provider of its profile (undefined: the top level) has no room for
   * a pod now, which is set aside for some minutes.
   */
  profileUnavailable(profile: string | undefined, minutes: number): string;
  tryLater(reason: string): string;

  // Results.
  planUnfinished: string;
  noResult: string;
  couldNotUse: string;
  ignoredChange(path: string): string;
  /** A text of the agent's output was too long: `length` characters, cut to `max`. */
  cutText(field: string, length: number, max: number): string;
  droppedChange(path: string, reason: DropReason): string;
  /** An attachment the agent did not get whole, named by its file or link's name. */
  missingAttachment(name: string, url: string, problem: AttachmentProblem): string;
  /**
   * After the attachments the platform refused for a limit of its own: why, with `reference`,
   * and how to give the agent such files through a release, with `docs`.
   */
  refusedAttachments(reference: string, docs: string): string;
  /**
   * A stage's agent ran without its generator tools of some kinds, and why (decision 2 of the plan
   * for media stages in teams).
   */
  missingTools(stage: Stage, missing: MissingTools): string;
  outOfTime: string;
  outOfTimeWrappedUp: string;
  /** The run's budget stopped it: its provider refused it, or it reached the reserve. */
  outOfBudget: string;
  outOfBudgetWrappedUp: string;
  partial: string;
  /** Review's `partial`: it did not finish, and its next run starts from its notes. */
  reviewPartial: string;
  maxRuns(stage: Stage, runs: number, max: number): string;
  stageNeedsMaintainer(stage: Stage): string;
  /** A team's run comment (docs/tasks/teams.md): a member's section heading, and the merge agent's. */
  teamMember(stage: Stage): string;
  teamMergeAgent: string;
  /** A section without a report. */
  teamNoReport: string;
  /** A member that found no seat, or no key, in this run. */
  teamNoSeat: string;
  teamNoKey: string;
  /** A member whose commit Codeman could not integrate in time. */
  teamUnintegrated: string;
  /** A team with members left to work: a later run resumes them. */
  teamPartial: string;
  agentReports(reason: string): string;
  missingWorkflows(paths: string): string;
  /** The task branch moved during the run, and nothing of the run was committed. */
  branchMoved: string;
  /** Why, with paths that come from the repository: the caller makes them inert. */
  branchMovedReason(reason: BranchMoved): string;
  awaitingWorkflows(stage: Stage, paths: string, reason: string): string;
  /** A stage needs the runs of workflows that are still staged, so the task goes on meanwhile. */
  deferredWorkflows(stage: Stage, paths: string, reason: string, next: Stage | undefined): string;
  /** Review passed, and the staged workflows wait to be accepted. */
  acceptAfterReview(paths: string): string;
  stageDecisions(stage: Stage, count: number): string;
  reviewRounds(rounds: number, max: number): string;
  skipped(reason: string): string;
  workDone: string;

  // Routing.
  /** The stages the routing agent chose, as a list of stage names. */
  routeChosen(stages: string): string;
  routeLabel: string;
  leftOutLabel: string;
  /**
   * The router's result could not be used, so the task is blocked, and how to try again;
   * `unfinished` when the agent did not finish or wrote no output.
   */
  routeBlocked(unfinished: boolean): string;

  // Accepting workflows.
  accepted(by: string, paths: string): string;
  acceptWaits: string;
  acceptResumes(stage: Stage): string;
  nothingStaged: string;
  stagedChanged: string;
  stagedChangedDetail(paths: string): string;
  stagedUnrecorded: string;

  // Answers.
  allAnswered: string;
  stillPending(count: number): string;
  commandProblem(problem: CommandProblem): string;
}
