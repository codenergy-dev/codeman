import assert from "node:assert/strict";
import { test } from "node:test";
import { HARNESS_PROMPT, type WrapUp } from "../prompt.ts";
import type { AgentRun } from "../sandbox.ts";
import { LifeSigns, type Spend, Watch } from "../watch.ts";
import { type Supervision, superviseAgent } from "./supervise.ts";

const MINUTE = 60_000;

interface Call {
  prompt: string;
  resume: boolean;
  timeoutMs: number;
}

/**
 * A supervision of a 50-minute run whose harness plays `script`: each call gets what the run
 * spent, the clock, and its interrupt, and returns how it ended.
 */
function supervision(
  script: ((context: {
    call: Call;
    clock: { now: number };
    spend: { value: number; refused: boolean };
    interrupt: AbortSignal | undefined;
  }) => Promise<AgentRun>)[],
  options: Partial<Supervision> & { reserve?: number; spent?: number } = {},
) {
  const clock = { now: 1_000_000 };
  const spend = { value: options.spent ?? 0, refused: false };
  const calls: Call[] = [];
  const logs: string[] = [];
  const deadline = clock.now + 50 * MINUTE;
  const watch = new Watch({
    deadline,
    agentMs: 50 * MINUTE,
    notice: options.resumes ?? true,
    reserve: options.reserve ?? 10,
    spend: async (): Promise<Spend> => ({ spent: spend.value, limit: 1, refused: spend.refused }),
    now: () => clock.now,
  });
  const supervised: Supervision = {
    watch,
    watchMs: 1,
    resumes: true,
    deadline,
    minutes: 50,
    wrapUpMinutes: 10,
    fixPrompt: () => undefined,
    prompts: {
      notice: (alarm) => `NOTICE ${alarm.reason}`,
      wrapUp: (wrapUp: WrapUp) =>
        `WRAP-UP ${wrapUp.reason} ${wrapUp.resumed ? "resumed" : "fresh"} ${wrapUp.spent ?? ""}`.trim(),
    },
    now: () => clock.now,
    log: { info: (message) => logs.push(message), warning: (message) => logs.push(message) },
    run: async (prompt, resume, timeoutMs, interrupt) => {
      const call = { prompt, resume, timeoutMs };
      calls.push(call);
      const step = script.shift();
      if (!step) throw new Error(`Unscripted call: ${prompt}`);
      return step({ call, clock, spend, interrupt });
    },
    ...options,
  };
  return { supervised, calls, logs, clock, spend };
}

/** A harness run that works until Codeman interrupts it. */
async function untilInterrupted(interrupt: AbortSignal | undefined): Promise<AgentRun> {
  if (!interrupt) throw new Error("Not watched.");
  if (!interrupt.aborted) {
    await new Promise((resolve) => interrupt.addEventListener("abort", resolve, { once: true }));
  }
  return { exitCode: null, timedOut: false, interrupted: true };
}

const done: AgentRun = { exitCode: 0, timedOut: false };

test("a run that ends well gets neither a notice nor a wrap-up", async () => {
  const { supervised, calls } = supervision([async () => done]);
  assert.deepEqual(await superviseAgent(supervised), { run: done, wrappedUp: false });
  assert.deepEqual(calls, [{ prompt: HARNESS_PROMPT, resume: false, timeoutMs: 50 * MINUTE }]);
});

test("at 80% of the budget, the agent is interrupted and its session resumed with the notice", async () => {
  const { supervised, calls, logs } = supervision([
    async ({ clock, spend, interrupt }) => {
      clock.now += 20 * MINUTE;
      spend.value = 0.8;
      return untilInterrupted(interrupt);
    },
    async ({ clock }) => {
      clock.now += 5 * MINUTE;
      return done;
    },
  ]);
  assert.deepEqual(await superviseAgent(supervised), { run: done, wrappedUp: false });
  assert.deepEqual(calls[1], { prompt: "NOTICE budget", resume: true, timeoutMs: 30 * MINUTE });
  assert.ok(logs.some((line) => line.startsWith("Notice to the agent: 80% of the run's budget")));
});

test("at the reserve, the agent is stopped and wraps up in its own session", async () => {
  const { supervised, calls, logs } = supervision([
    async ({ spend, interrupt }) => {
      spend.value = 0.8;
      return untilInterrupted(interrupt);
    },
    async ({ spend, interrupt }) => {
      spend.value = 0.91;
      return untilInterrupted(interrupt);
    },
    async ({ call }) => {
      assert.equal(call.timeoutMs, 10 * MINUTE);
      return done;
    },
  ]);
  const result = await superviseAgent(supervised);
  assert.deepEqual(result, {
    run: { exitCode: null, timedOut: false, interrupted: true },
    wrappedUp: true,
    budget: "reserve",
  });
  assert.equal(calls[2]?.prompt, "WRAP-UP budget resumed 0.91");
  assert.equal(calls[2]?.resume, true);
  assert.ok(logs.some((line) => line.startsWith("The run spent 91% of its budget")));
});

test("out of time, the agent wraps up in its own session, after the time's notice", async () => {
  const { supervised, calls } = supervision([
    async ({ clock, interrupt }) => {
      clock.now += 40 * MINUTE;
      return untilInterrupted(interrupt);
    },
    async ({ clock }) => {
      clock.now += 10 * MINUTE;
      return { exitCode: null, timedOut: true };
    },
    async () => done,
  ]);
  const result = await superviseAgent(supervised);
  assert.deepEqual(result, { run: { exitCode: null, timedOut: true }, wrappedUp: true });
  assert.deepEqual(
    calls.map(({ prompt, resume }) => [prompt, resume]),
    [
      [HARNESS_PROMPT, false],
      ["NOTICE time", true],
      ["WRAP-UP time resumed", true],
    ],
  );
});

test("a harness that cannot resume gets no notice, and wraps up in a new session", async () => {
  const { supervised, calls } = supervision(
    [
      async ({ spend, interrupt }) => {
        spend.value = 0.85;
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(interrupt?.aborted, false, "no notice");
        spend.value = 0.95;
        return untilInterrupted(interrupt);
      },
      async () => done,
    ],
    { resumes: false },
  );
  const result = await superviseAgent(supervised);
  assert.equal(result.budget, "reserve");
  assert.deepEqual(calls[1], {
    prompt: "WRAP-UP budget fresh 0.95",
    resume: false,
    timeoutMs: 10 * MINUTE,
  });
});

test("a run already past a threshold when the agent starts gets the notice in its first prompt", async () => {
  const notice = supervision([async () => done], { spent: 0.82 });
  await superviseAgent(notice.supervised);
  assert.equal(notice.calls[0]?.prompt, `${HARNESS_PROMPT}\n\nNOTICE budget`);

  const spent = supervision([async () => done], { spent: 0.95 });
  const result = await superviseAgent(spent.supervised);
  assert.deepEqual(result, { run: done, wrappedUp: true, budget: "reserve" });
  assert.deepEqual(spent.calls, [
    { prompt: "WRAP-UP budget fresh 0.95", resume: false, timeoutMs: 10 * MINUTE },
  ]);
});

test("without a wrap-up, as planning, the reserve stops nothing", async () => {
  const { supervised, calls } = supervision(
    [
      async ({ spend, interrupt }) => {
        spend.value = 0.95;
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(interrupt?.aborted, false);
        return done;
      },
    ],
    { wrapUpMinutes: 0, reserve: 0, spent: 0.85 },
  );
  assert.deepEqual(await superviseAgent(supervised), { run: done, wrappedUp: false });
  assert.equal(calls.length, 1);
});

test("the fix pass resumes the session, and is skipped once the budget is spent", async () => {
  const fix = supervision([async () => ({ exitCode: 0, timedOut: false }), async () => done], {
    fixPrompt: (pass: number) => (pass === 0 ? "FIX" : undefined),
  });
  await superviseAgent(fix.supervised);
  assert.deepEqual(fix.calls[1], { prompt: "FIX", resume: true, timeoutMs: 50 * MINUTE });

  const spent = supervision(
    [
      async ({ spend }) => {
        spend.refused = true;
        return { exitCode: 1, timedOut: false };
      },
    ],
    { fixPrompt: (pass: number) => (pass === 0 ? "FIX" : undefined), reserve: 0 },
  );
  const result = await superviseAgent(spent.supervised);
  assert.deepEqual(result, {
    run: { exitCode: 1, timedOut: false },
    wrappedUp: false,
    budget: "spent",
  });
  assert.equal(spent.calls.length, 1, "no fix pass");
  assert.ok(spent.logs.some((line) => line.includes("The run's budget is spent")));
});

test("a fix pass stopped at the reserve wraps up; one that fails keeps the first outcome", async () => {
  const reserve = supervision(
    [
      async () => done,
      async ({ spend, interrupt }) => {
        spend.value = 0.9;
        return untilInterrupted(interrupt);
      },
      async () => done,
    ],
    { fixPrompt: (pass: number) => (pass === 0 ? "FIX" : undefined) },
  );
  const result = await superviseAgent(reserve.supervised);
  assert.equal(result.wrappedUp, true);
  assert.equal(result.budget, "reserve");

  const failed = supervision([async () => done, async () => ({ exitCode: 1, timedOut: false })], {
    fixPrompt: (pass: number) => (pass === 0 ? "FIX" : undefined),
  });
  assert.deepEqual(await superviseAgent(failed.supervised), { run: done, wrappedUp: false });
  assert.ok(failed.logs.includes("The agent did not finish its fix pass."));
});

test("a wrap-up that fails leaves the run as it was; a run stopped by its gateway gets none", async () => {
  const failing = supervision([
    async ({ clock }) => {
      clock.now += 50 * MINUTE;
      return { exitCode: null, timedOut: true };
    },
    async () => ({ exitCode: null, timedOut: true }),
  ]);
  const result = await superviseAgent(failing.supervised);
  assert.equal(result.wrappedUp, false);
  assert.ok(failing.logs.includes("The wrap-up did not finish."));

  const controller = new AbortController();
  const stopped = supervision(
    [
      async () => {
        controller.abort(new Error("No worker."));
        return { exitCode: null, timedOut: false, stopped: "No worker." };
      },
    ],
    { stopped: controller.signal, fixPrompt: (pass: number) => (pass === 0 ? "FIX" : undefined) },
  );
  assert.deepEqual(await superviseAgent(stopped.supervised), {
    run: { exitCode: null, timedOut: false, stopped: "No worker." },
    wrappedUp: false,
  });
});

test("an agent that ends as the reserve is reached gets no fix pass, and keeps its outcome", async () => {
  const { supervised, calls } = supervision(
    [
      async ({ spend, interrupt }) => {
        spend.value = 0.95;
        // It ends on its own, as the watch sees the reserve.
        while (!interrupt?.aborted) await new Promise((resolve) => setTimeout(resolve, 1));
        return done;
      },
    ],
    { fixPrompt: (pass: number) => (pass === 0 ? "FIX" : undefined) },
  );
  assert.deepEqual(await superviseAgent(supervised), { run: done, wrappedUp: false });
  assert.equal(calls.length, 1, "no fix pass on the reserve");
});

test("after hooks that fail start fix passes while they fail, up to their attempts", async () => {
  // The hooks fail after the first session, and pass after the first fix pass.
  let hookRuns = 0;
  const failing = () => hookRuns++ === 0;
  const once = supervision([async () => done, async () => done], {
    fixPrompt: (pass: number) => (failing() && pass < 2 ? "FIX HOOKS" : undefined),
  });
  await superviseAgent(once.supervised);
  assert.deepEqual(
    once.calls.map((call) => call.prompt),
    [once.calls[0]?.prompt, "FIX HOOKS"],
  );
  assert.equal(hookRuns, 2, "the hooks ran after each session");

  // Hooks that keep failing stop at their attempts.
  const always = supervision([async () => done, async () => done, async () => done], {
    fixPrompt: (pass: number) => (pass < 2 ? "FIX HOOKS" : undefined),
  });
  await superviseAgent(always.supervised);
  assert.equal(always.calls.length, 3, "the session and two fix passes");
});

test("the step's signs of life go on across its sessions, its hooks and its wrap-up, until it stops them", async () => {
  // The signs, as the agent step starts them before anything else (docs/inference/pods.md#signs-of-life).
  let phase = "setup";
  const signed: string[] = [];
  let tick = () => {};
  let waits = 0;
  const signs = new LifeSigns({
    wait: (_ms, signal) =>
      new Promise<void>((resolve) => {
        waits++;
        tick = resolve;
        signal.addEventListener("abort", () => resolve(), { once: true });
      }),
  });
  const settle = async (count: number) => {
    while (waits < count) await new Promise((resolve) => setImmediate(resolve));
  };
  signs.start([
    {
      name: "the run",
      read: async () => {
        signed.push(phase);
        return { spent: 0, limit: 1, refused: false };
      },
    },
  ]);
  /** A minute passes in the current phase: one more sign. */
  const minute = async () => {
    const count = waits;
    tick();
    await settle(count + 1);
  };
  await settle(1);

  // Out of time: a session, then the wrap-up.
  const timedOut = supervision([
    async ({ clock }) => {
      phase = "session";
      await minute();
      clock.now += 50 * MINUTE;
      return { exitCode: null, timedOut: true };
    },
    async () => {
      phase = "wrap-up";
      await minute();
      return done;
    },
  ]);
  assert.equal((await superviseAgent(timedOut.supervised)).wrappedUp, true);
  // With time left: a session, then the after hooks, which pass.
  const hooked = supervision(
    [
      async () => {
        phase = "session";
        return done;
      },
    ],
    {
      fixPrompt: async () => {
        phase = "hooks";
        await minute();
        return undefined;
      },
    },
  );
  await superviseAgent(hooked.supervised);
  phase = "collect";
  await minute();
  await signs.stop();
  assert.deepEqual(signed, ["setup", "session", "wrap-up", "hooks", "collect"]);
});
