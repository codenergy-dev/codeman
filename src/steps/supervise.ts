import { HARNESS_PROMPT, type WrapUp } from "../prompt.ts";
import type { AgentRun } from "../sandbox.ts";
import type { Alarm, Watch } from "../watch.ts";

/** Time the agent needs at least to fix its output in the same run. */
export const FIX_MS = 2 * 60_000;

/** What the agent job supervises: the harness, the watch over the run, and the prompts. */
export interface Supervision {
  /** Runs the harness once: a new session, or with `resume` the last one; `interrupt` stops it. */
  run(
    prompt: string,
    resume: boolean,
    timeoutMs: number,
    interrupt?: AbortSignal,
  ): Promise<AgentRun>;
  watch: Pick<Watch, "check" | "start" | "refused">;
  /** For tests: how often the watch checks while the agent works. */
  watchMs?: number;
  /** Whether the harness resumes a stopped session (`Harness.resumes`). */
  resumes: boolean;
  /** When the agent's time ends, in milliseconds since the epoch. */
  deadline: number;
  /** The agent's minutes, as the wrap-up tells them. */
  minutes: number;
  /** The wrap-up's minutes; 0 for none (`wrapUpMinutesOf`). */
  wrapUpMinutes: number;
  /** Aborted when the run stops before the agent ends, as a Serverless run with no worker. */
  stopped?: AbortSignal | undefined;
  /**
   * The prompt of fix pass `pass` (0 for the first), when Codeman would reject or drop some of the
   * agent's work, or the repository's `after` hooks fail; undefined to end. It may run the hooks.
   */
  fixPrompt(pass: number): string | undefined | Promise<string | undefined>;
  prompts: {
    notice(alarm: Extract<Alarm, { kind: "notice" }>): string;
    wrapUp(wrapUp: WrapUp): string;
  };
  now(): number;
  log: { info(message: string): void; warning(message: string): void };
}

/** How the agent's work ended, for the manifest. */
export interface Supervised {
  /** The agent's own run: the first session's, or the fix pass's when it succeeded. */
  run: AgentRun;
  /** A wrap-up ran and finished. */
  wrappedUp: boolean;
  /**
   * The run's budget stopped it: it reached the reserve (`reserve`), or its provider refuses its
   * requests (`spent`).
   */
  budget?: "reserve" | "spent";
}

/**
 * Runs the agent until it ends, with what Codeman adds around it (docs/runs/agent.md):
 *
 * 1. the notice, once 80% of the time or of the budget is used: the agent is interrupted and its
 *    session resumed with it;
 * 2. the fix passes, when the agent ended with time and budget left, while its output, its
 *    changes or the repository's `after` hooks have problems;
 * 3. the wrap-up, when its time ran out or its spend reached the budget reserve: in its own
 *    session when the harness resumes one, else in a new one.
 */
export async function superviseAgent(s: Supervision): Promise<Supervised> {
  const left = () => Math.max(0, s.deadline - s.now());
  let reason: WrapUp["reason"] | undefined;
  let spent: number | undefined;
  let started = false;
  /** The reserve was reached as the agent ended on its own: its outcome stands, without a fix. */
  let reserved = false;
  let run: AgentRun = { exitCode: 0, timedOut: false };

  // A pod's start counts against its run, so a run may begin past a threshold: the notice then
  // goes with the first prompt instead of interrupting the agent at once.
  const first = await s.watch.check();
  if (first?.kind === "wrap-up") {
    reason = "budget";
    spent = first.spent.spent / first.spent.limit;
  } else {
    const prompt = first ? `${HARNESS_PROMPT}\n\n${noticed(s, first)}` : HARNESS_PROMPT;
    const main = await watched(s, prompt, false, left);
    started = true;
    run = main.run;
    reserved = main.reserved;
    if (main.wrapUp) {
      reason = "budget";
      spent = main.wrapUp.spent.spent / main.wrapUp.spent.limit;
    } else if (run.timedOut) reason = "time";
  }

  let budget: Supervised["budget"];
  if (!reason && !s.stopped?.aborted) {
    if (await s.watch.refused()) {
      budget = "spent";
      s.log.warning("The run's budget is spent: its provider refuses its requests. No fix pass.");
    } else if (!reserved) {
      // While time is left: an output Codeman would reject or cut, the changes it would drop, and
      // the after hooks that fail go back to the agent, as long as `fixPrompt` gives a prompt.
      for (let pass = 0; left() >= FIX_MS; pass++) {
        const prompt = await s.fixPrompt(pass);
        if (!prompt) break;
        const fix = await watched(s, prompt, true, left);
        if (fix.wrapUp) {
          reason = "budget";
          spent = fix.wrapUp.spent.spent / fix.wrapUp.spent.limit;
          break;
        }
        if (fix.run.exitCode !== 0 || fix.run.timedOut) {
          // A fix can only help: one that fails leaves the outcome before it, and apply validates.
          s.log.warning("The agent did not finish its fix pass.");
          break;
        }
        run = fix.run;
      }
    }
  }

  let wrappedUp = false;
  if (reason && s.wrapUpMinutes > 0 && !s.stopped?.aborted) {
    const resumed = s.resumes && started;
    s.log.info(
      reason === "time"
        ? `The agent ran out of time: a wrap-up of up to ${s.wrapUpMinutes} minutes leaves its work consistent.`
        : `The run spent ${percent(spent ?? 1)} of its budget, which leaves its reserve: a wrap-up of up to ${s.wrapUpMinutes} minutes leaves the agent's work consistent.`,
    );
    const wrapUp = await s.run(
      s.prompts.wrapUp({
        reason,
        resumed,
        minutes: s.minutes,
        spent,
        wrapUpMinutes: s.wrapUpMinutes,
      }),
      resumed,
      s.wrapUpMinutes * 60_000,
    );
    // One that fails leaves the tree as it left it, and apply reads it as out of time or budget.
    wrappedUp = wrapUp.exitCode === 0 && !wrapUp.timedOut;
    if (!wrappedUp) s.log.warning("The wrap-up did not finish.");
    if (!started) run = wrapUp;
  }
  if (reason === "budget") budget = "reserve";
  if (reason && !s.stopped?.aborted && (await s.watch.refused())) {
    budget = "spent";
    s.log.warning("The run's budget is spent: its provider refuses its requests.");
  }
  return { run, wrappedUp, ...(budget ? { budget } : {}) };
}

/**
 * Runs the harness while the watch checks the run: a notice interrupts the agent, which goes on
 * in its session with it; the wrap-up interrupts it and ends this.
 */
async function watched(
  s: Supervision,
  prompt: string,
  resume: boolean,
  left: () => number,
): Promise<{ run: AgentRun; wrapUp?: Extract<Alarm, { kind: "wrap-up" }>; reserved: boolean }> {
  let next = { prompt, resume };
  for (;;) {
    const interrupt = new AbortController();
    let alarm: Alarm | undefined;
    const stop = s.watch.start((found) => {
      alarm ??= found;
      interrupt.abort();
    }, s.watchMs);
    let run: AgentRun;
    try {
      run = await s.run(next.prompt, next.resume, left(), interrupt.signal);
    } finally {
      await stop();
    }
    const found = alarm as Alarm | undefined;
    if (!run.interrupted || !found) return { run, reserved: found?.kind === "wrap-up" };
    if (found.kind === "wrap-up") return { run, wrapUp: found, reserved: true };
    next = { prompt: noticed(s, found), resume: true };
  }
}

/** The notice's prompt, logged. */
function noticed(s: Supervision, alarm: Extract<Alarm, { kind: "notice" }>): string {
  const what =
    alarm.reason === "budget" && alarm.spent
      ? `${percent(alarm.spent.spent / alarm.spent.limit)} of the run's budget is spent`
      : `${s.minutes - Math.round((s.deadline - s.now()) / 60_000)} of its ${s.minutes} minutes are used`;
  s.log.info(`Notice to the agent: ${what}. It saves its work, then goes on.`);
  return s.prompts.notice(alarm);
}

function percent(part: number): string {
  return `${Math.round(part * 100)}%`;
}
