import assert from "node:assert/strict";
import { test } from "node:test";
import { Gateway, sha256 } from "./gateway/gateway.ts";
import { fakeEngine } from "./testing/fake-gpu.ts";
import {
  ALIVE_MS,
  type Alarm,
  gatewaySpend,
  LifeSigns,
  openRouterSpend,
  type Spend,
  type SpendSource,
  Unsupported,
  Watch,
  type WatchOptions,
} from "./watch.ts";

const MINUTE = 60_000;

/** A watch over 50 minutes from `now`, whose source tells what `spent` holds. */
function watch(options: Partial<WatchOptions> & { clock: { now: number } }) {
  const logs: string[] = [];
  const instance = new Watch({
    deadline: options.clock.now + 50 * MINUTE,
    agentMs: 50 * MINUTE,
    notice: true,
    reserve: 10,
    now: () => options.clock.now,
    log: (message) => logs.push(message),
    ...options,
  });
  return { instance, logs };
}

const spending = (spent: { value: number; limit?: number }): SpendSource => {
  return async () => ({ spent: spent.value, limit: spent.limit ?? 1, refused: false });
};

test("the notice comes once, at 80% of the time, and no wrap-up without a spend", async () => {
  const clock = { now: 1_000_000 };
  const { instance } = watch({ clock });
  assert.equal(await instance.check(), undefined);
  clock.now += 40 * MINUTE - 1;
  assert.equal(await instance.check(), undefined);
  clock.now += 1;
  assert.deepEqual(await instance.check(), { kind: "notice", reason: "time", spent: undefined });
  clock.now += 9 * MINUTE;
  assert.equal(await instance.check(), undefined, "once");
});

test("the notice at 80% of the budget, then the wrap-up at the reserve", async () => {
  const clock = { now: 1_000_000 };
  const spent = { value: 0.5 };
  const { instance } = watch({ clock, spend: spending(spent) });
  assert.equal(await instance.check(), undefined);
  spent.value = 0.8;
  const notice = await instance.check();
  assert.equal(notice?.kind === "notice" && notice.reason, "budget");
  clock.now += 45 * MINUTE;
  spent.value = 0.85;
  assert.equal(await instance.check(), undefined, "the time's notice too was given");
  spent.value = 0.9;
  assert.deepEqual(await instance.check(), {
    kind: "wrap-up",
    spent: { spent: 0.9, limit: 1, refused: false },
  });
  spent.value = 0.95;
  assert.equal(await instance.check(), undefined, "once");
});

test("a spend past both thresholds at once wraps up without a notice", async () => {
  const clock = { now: 1_000_000 };
  const { instance } = watch({ clock, spend: spending({ value: 0.92 }) });
  assert.equal((await instance.check())?.kind, "wrap-up");
  assert.equal(await instance.check(), undefined);
});

test("a reserve of 0 never wraps up, and a harness that cannot resume gets no notice", async () => {
  const clock = { now: 1_000_000 };
  const spent = { value: 0.99 };
  const off = watch({ clock, spend: spending(spent), reserve: 0 });
  assert.equal(off.instance.wrapUpAt, undefined);
  assert.equal((await off.instance.check())?.kind, "notice");
  assert.equal(await off.instance.check(), undefined);

  const silent = watch({ clock, spend: spending(spent), notice: false, reserve: 0 });
  clock.now += 49 * MINUTE;
  assert.equal(await silent.instance.check(), undefined);
  const wraps = watch({ clock, spend: spending(spent), notice: false, reserve: 30 });
  assert.equal(wraps.instance.wrapUpAt, 0.7);
  assert.equal((await wraps.instance.check())?.kind, "wrap-up", "the wrap-up needs no notice");
});

test("a source that cannot tell is dropped for the time alone; one that fails warns once", async () => {
  const clock = { now: 1_000_000 };
  const unsupported = watch({
    clock,
    spend: async () => {
      throw new Unsupported("The pod's gateway does not report the run's spend.");
    },
  });
  assert.equal(await unsupported.instance.check(), undefined);
  assert.equal(await unsupported.instance.check(), undefined);
  assert.deepEqual(unsupported.logs, [
    "The pod's gateway does not report the run's spend. Codeman watches the agent's time alone.",
  ]);
  clock.now += 40 * MINUTE;
  assert.equal((await unsupported.instance.check())?.kind, "notice");

  let calls = 0;
  const failing = watch({
    clock: { now: 1_000_000 },
    spend: async () => {
      calls++;
      throw new Error("The gateway answered 502.");
    },
  });
  assert.equal(await failing.instance.check(), undefined);
  assert.equal(await failing.instance.check(), undefined);
  assert.equal(calls, 2, "it tries again");
  assert.deepEqual(failing.logs, ["Could not read the run's spend: The gateway answered 502."]);
});

test("tells a run its provider refuses for its budget", async () => {
  const clock = { now: 1_000_000 };
  const answers: Spend[] = [
    { spent: 0.5, limit: 1, refused: false },
    { spent: 0.5, limit: 1, refused: true },
    { spent: 1, limit: 1, refused: false },
  ];
  const { instance } = watch({ clock, spend: async () => answers.shift() as Spend });
  assert.equal(await instance.refused(), false);
  assert.equal(await instance.refused(), true);
  assert.equal(await instance.refused(), true);
  assert.equal(await watch({ clock }).instance.refused(), false, "unknown without a source");
});

test("checks at once, then every interval, until it is stopped", async () => {
  const clock = { now: 1_000_000 };
  const spent = { value: 0 };
  const { instance } = watch({ clock, spend: spending(spent) });
  const alarms: Alarm["kind"][] = [];
  const waits: number[] = [];
  let tick = () => {};
  const stop = instance.start(
    (alarm) => alarms.push(alarm.kind),
    5,
    (ms, signal) =>
      new Promise<void>((resolve) => {
        waits.push(ms);
        tick = resolve;
        signal.addEventListener("abort", () => resolve(), { once: true });
      }),
  );
  const next = async (value: number) => {
    spent.value = value;
    const before = waits.length;
    tick();
    while (waits.length === before) await new Promise((resolve) => setImmediate(resolve));
  };
  while (waits.length === 0) await new Promise((resolve) => setImmediate(resolve));
  await next(0.8);
  await next(0.9);
  await stop();
  assert.deepEqual(alarms, ["notice", "wrap-up"]);
  assert.deepEqual(waits, [5, 5, 5]);
});

/** A run's spend that leaves it all its limit. */
const FREE: Spend = { spent: 0, limit: 1, refused: false };

/** A wait the test ends by hand, one tick at a time, which records each interval asked. */
function ticks() {
  const waits: number[] = [];
  let tick = () => {};
  const wait = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      waits.push(ms);
      tick = resolve;
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
  const settle = async (count: number) => {
    while (waits.length < count) await new Promise((resolve) => setImmediate(resolve));
  };
  return { waits, wait, next: () => tick(), settle };
}

test("signs each pod run's life every minute, the first at once, until the step stops it", async () => {
  const reads: string[] = [];
  const logs: string[] = [];
  const clock = ticks();
  const signs = new LifeSigns({ wait: clock.wait, log: (message) => logs.push(message) });
  let failing = true;
  signs.start([
    {
      name: "the run",
      read: async () => {
        reads.push("run");
        return FREE;
      },
    },
    {
      name: "the run on the pod of speech",
      read: async () => {
        reads.push("tool");
        if (failing) throw new Error("The gateway answered 502.");
        return { spent: 0, limit: 1, refused: false };
      },
    },
    {
      name: "an older gateway's run",
      read: async () => {
        reads.push("older");
        throw new Unsupported("The pod's gateway does not report the run's spend.");
      },
    },
  ]);
  // Started twice, as by a retry: it signs once a minute still.
  signs.start([
    {
      name: "again",
      read: async () => {
        reads.push("again");
        return FREE;
      },
    },
  ]);
  await clock.settle(1);
  assert.deepEqual(reads, ["run", "tool", "older"], "at once, before any session or hook");
  clock.next();
  await clock.settle(2);
  failing = false;
  clock.next();
  await clock.settle(3);
  await signs.stop();
  assert.deepEqual(clock.waits, [ALIVE_MS, ALIVE_MS, ALIVE_MS]);
  assert.equal(ALIVE_MS, 60_000);
  assert.deepEqual(
    reads,
    ["run", "tool", "older", "run", "tool", "run", "tool"],
    "a failed read is tried again; an older gateway is read no more",
  );
  assert.deepEqual(logs, [
    "Could not sign the life of the run on the pod of speech on its pod's gateway (The gateway answered 502.); trying again every 60 seconds.",
  ]);
  const after = reads.length;
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(reads.length, after, "nothing after the stop");
});

test("signs nothing without pod runs, and a stop before the start signs nothing", async () => {
  const clock = ticks();
  const none = new LifeSigns({ wait: clock.wait });
  none.start([]);
  await none.stop();
  assert.deepEqual(clock.waits, []);
  let read = false;
  const stopped = new LifeSigns({ wait: clock.wait });
  await stopped.stop();
  stopped.start([
    {
      name: "the run",
      read: async () => {
        read = true;
        return FREE;
      },
    },
  ]);
  await stopped.stop();
  assert.equal(read, false);
});

test("a gateway records the signs of the run's own token, which keep a run that asked for them", async () => {
  let now = 1_000_000;
  const gateway = new Gateway({
    upstream: "http://127.0.0.1:1/v1",
    engine: fakeEngine,
    now: () => now,
  });
  gateway.startRun({
    tokenSha256: sha256("token"),
    limit: 1,
    start: now,
    meter: { kind: "time", pricePerSecond: 0.0001 },
    task: "7",
    alive: true,
  });
  const { server, url } = await gateway.listen();
  try {
    const clock = ticks();
    const signs = new LifeSigns({ wait: clock.wait });
    signs.start([{ name: "the run", read: gatewaySpend(`${url}/v1`, "token") }]);
    for (let minute = 1; minute <= 10; minute++) {
      await clock.settle(minute);
      now += ALIVE_MS;
      gateway.expireRuns(30 * MINUTE, 5 * MINUTE);
      clock.next();
    }
    await clock.settle(11);
    await signs.stop();
    assert.equal(gateway.serving, true, "10 minutes of signs, without a request");
    now += 5 * MINUTE;
    gateway.expireRuns(30 * MINUTE, 5 * MINUTE);
    assert.equal(gateway.serving, false, "5 minutes after the step's end");
  } finally {
    server.close();
  }
});

test("reads a run's spend from its gateway, and an older gateway cannot tell", async () => {
  let now = 1_000_000;
  const gateway = new Gateway({
    upstream: "http://127.0.0.1:1/v1",
    engine: fakeEngine,
    now: () => now,
  });
  gateway.startRun({
    tokenSha256: sha256("token"),
    limit: 0.01,
    start: now,
    meter: { kind: "time", pricePerSecond: 0.0001 },
    task: "7",
  });
  const { server, url } = await gateway.listen();
  try {
    now += 30_000;
    const read = await gatewaySpend(`${url}/v1`, "token")(AbortSignal.timeout(5_000));
    assert.ok(Math.abs(read.spent - 0.003) < 1e-9);
    assert.equal(read.limit, 0.01);
    assert.equal(read.refused, false);
    await assert.rejects(gatewaySpend(`${url}/v1`, "other")(AbortSignal.timeout(5_000)), {
      message: "The gateway answered 401.",
    });
    const older: typeof fetch = async () => new Response("{}", { status: 404 });
    await assert.rejects(
      gatewaySpend(`${url}/v1`, "token", older)(AbortSignal.timeout(5_000)),
      Unsupported,
    );
  } finally {
    server.close();
  }
});

test("reads a run's spend from its OpenRouter key", async () => {
  const requests: { url: string; authorization: string | null }[] = [];
  const answers = [
    { data: { usage: 0.25, limit: 1, limit_remaining: 0.75 } },
    { data: { usage: 1.01, limit: 1, limit_remaining: 0 } },
    { data: { usage: 0, limit: null, limit_remaining: null } },
  ];
  const fetchFn: typeof fetch = async (input, init) => {
    requests.push({
      url: String(input),
      authorization: new Headers(init?.headers).get("authorization"),
    });
    return new Response(JSON.stringify(answers.shift()), { status: 200 });
  };
  const source = openRouterSpend("sk-or-v1-run", fetchFn);
  const signal = AbortSignal.timeout(5_000);
  assert.deepEqual(await source(signal), { spent: 0.25, limit: 1, refused: false });
  assert.deepEqual(await source(signal), { spent: 1.01, limit: 1, refused: true });
  await assert.rejects(source(signal), Unsupported);
  assert.deepEqual(requests[0], {
    url: "https://openrouter.ai/api/v1/key",
    authorization: "Bearer sk-or-v1-run",
  });
  const large: typeof fetch = async () => new Response("x".repeat(100_000), { status: 200 });
  await assert.rejects(openRouterSpend("k", large)(signal), {
    message: "The answer is too large.",
  });
});
