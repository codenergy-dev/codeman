import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import {
  DEFAULT_GENERATE_ENGINE,
  DEFAULT_GENERATE_KINDS,
  DEFAULT_GENERATE_SETTINGS,
  DEFAULT_PROVIDER,
  DEFAULT_VLLM_SWAP,
  GENERATE_ENGINES,
  GENERATE_SETTINGS,
  GPU_TYPES,
  PROVIDERS,
  SALAD_MINUTES,
  VLLM_SWAPS,
} from "./live/check.ts";
import { OPENROUTER_KINDS } from "./live/openrouter-check.ts";
import { PROFILE_GROUPS } from "./runtime/scenario/filter.ts";

/**
 * The rules of the e2e workflow (docs/plans/2026-11-04-run-e2e-on-github-runners.md, "Secrets and
 * what a public repository shows"): started by hand only, read-only, and each provider's key, and
 * Salad's organization and project, only in the pod job's steps that call the provider, under the
 * `E2E` environment, and only when the run chose that provider; the OpenRouter check's key only in
 * the OpenRouter job's step that calls OpenRouter, under the same environment.
 */
const text = readFileSync(".github/workflows/e2e.yml", "utf8");
interface Step {
  uses?: string;
  if?: string;
  run?: string;
  "timeout-minutes"?: number;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}
interface Job {
  if?: string;
  "timeout-minutes"?: number;
  strategy?: { matrix?: { group?: string } };
  environment?: string;
  steps: Step[];
}
const workflow = parse(text) as {
  on: { workflow_dispatch: { inputs: Record<string, { options?: string[]; default?: unknown }> } };
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
};

test("the e2e workflow is started by hand only, and reads the repository only", () => {
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.ok(!text.includes("pull_request_target"));
  assert.deepEqual(workflow.permissions, { contents: "read" });
  for (const job of Object.values(workflow.jobs)) {
    assert.ok(!("permissions" in job), "no job widens the permissions");
    for (const step of job.steps) {
      if (step.uses?.startsWith("actions/checkout@")) {
        assert.equal(step.with?.["persist-credentials"], false);
      }
      if (step.uses) assert.match(step.uses, /@[0-9a-f]{40}$/, "actions pinned by SHA");
    }
  }
});

/** Each value of the environment's, the provider whose steps get it, and its context. */
const ACCOUNT = {
  CODEMAN_RUNPOD_API_KEY: ["runpod", "secrets"],
  CODEMAN_SALAD_API_KEY: ["salad", "secrets"],
  CODEMAN_SALAD_ORGANIZATION: ["salad", "vars"],
  CODEMAN_SALAD_PROJECT: ["salad", "vars"],
} as const;

test("only the live jobs name the environment, and only their calling steps get the account", () => {
  const { suite, pod, openrouter } = workflow.jobs;
  assert.ok(suite && pod && openrouter);
  assert.equal(suite.environment, undefined);
  assert.equal(suite.if, "inputs.check == 'suite'");
  assert.equal(pod.environment, "E2E");
  assert.equal(pod.if, "inputs.check == 'pod'");
  const names = Object.keys(ACCOUNT);
  assert.equal(
    [...text.matchAll(/\b(secrets|vars)\./g)].length,
    names.length * 2 + 1,
    "the account, in two steps only, and the OpenRouter check's key in one",
  );
  // The OpenRouter check's key, an API key with a limit, never the management key, in one step.
  assert.equal(openrouter.environment, "E2E");
  assert.equal(openrouter.if, "inputs.check == 'openrouter'");
  assert.ok(!text.includes("MANAGEMENT_KEY"));
  const checking = openrouter.steps.filter((step) => step.env?.CODEMAN_OPENROUTER_API_KEY);
  assert.deepEqual(
    checking.map((step) => [step.run, step.env?.CODEMAN_OPENROUTER_API_KEY]),
    [["node e2e/live/openrouter.ts", `\${{ secrets.CODEMAN_OPENROUTER_API_KEY }}`]],
  );
  assert.ok(!openrouter.steps.some((step) => step.uses?.startsWith("actions/upload-artifact@")));
  const keyed = pod.steps.filter((step) => names.some((name) => step.env?.[name] !== undefined));
  assert.deepEqual(
    keyed.map((step) => step.run),
    ["node e2e/live/pod.ts", "node e2e/live/pod.ts --cleanup"],
  );
  for (const step of keyed) {
    for (const [name, [provider, context]] of Object.entries(ACCOUNT)) {
      assert.equal(
        step.env?.[name],
        `\${{ inputs.provider == '${provider}' && ${context}.${name} || '' }}`,
        name,
      );
    }
    assert.equal(step.env?.CODEMAN_POD_CHECK_PROVIDER, `\${{ inputs.provider }}`);
  }
  // Inputs reach scripts through the environment, never inside a script.
  for (const job of Object.values(workflow.jobs)) {
    for (const step of job.steps) assert.ok(!step.run?.includes("${{"), step.run);
  }
});

test("the pod job uploads its pods' logs, after the cleanup, whatever happened, kept 1 day", () => {
  const pod = workflow.jobs.pod as Job;
  const directory = `\${{ runner.temp }}/pod-logs`;
  const check = pod.steps.find((step) => step.run === "node e2e/live/pod.ts");
  assert.equal(check?.env?.CODEMAN_POD_CHECK_LOGS_DIR, directory);
  // Only the check's step names the directory: the cleanup fetches no log.
  const naming = pod.steps.filter((step) => step.env?.CODEMAN_POD_CHECK_LOGS_DIR !== undefined);
  assert.equal(naming.length, 1);
  const uploads = pod.steps.filter((step) => step.uses?.startsWith("actions/upload-artifact@"));
  assert.equal(uploads.length, 1);
  const [upload] = uploads as [Step];
  // The same pin as Codeman's other workflows' (docs/web/github/upload-artifact-readme-md-at-043fb46.md).
  assert.equal(upload.uses, "actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a");
  assert.match(
    text,
    /actions\/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7\.0\.1/,
  );
  assert.equal(upload.if, "always()");
  assert.deepEqual(upload.with, {
    name: `pod-logs-attempt-\${{ github.run_attempt }}`,
    path: `${directory}/`,
    "if-no-files-found": "ignore",
    "retention-days": 1,
  });
  assert.equal(upload.env, undefined, "the upload gets no key");
  const cleanup = pod.steps.findIndex((step) => step.run === "node e2e/live/pod.ts --cleanup");
  assert.equal(pod.steps.indexOf(upload), cleanup + 1, "after the pods are gone");
  assert.equal(pod.steps.at(-1), upload);
  // The suite's report uploads only on failure; the OpenRouter job uploads nothing.
  assert.ok(
    !workflow.jobs.openrouter?.steps.some((step) => step.uses?.includes("upload-artifact")),
  );
});

test("the pod job outlasts the check's longest run, so that its cleanup and upload still run", () => {
  const pod = workflow.jobs.pod as Job;
  const check = pod.steps.find((step) => step.run === "node e2e/live/pod.ts");
  const cleanup = pod.steps.find((step) => step.run === "node e2e/live/pod.ts --cleanup");
  const [checkMinutes, cleanupMinutes, jobMinutes] = [
    check?.["timeout-minutes"],
    cleanup?.["timeout-minutes"],
    pod["timeout-minutes"],
  ];
  assert.ok(checkMinutes !== undefined && cleanupMinutes !== undefined && jobMinutes !== undefined);
  // The run's own stop, on Salad, then its pods' end and logs.
  assert.ok(checkMinutes >= SALAD_MINUTES + 10, `${checkMinutes}`);
  // npm ci and the upload fit in what is left.
  assert.ok(jobMinutes >= checkMinutes + cleanupMinutes + 10, `${jobMinutes}`);
});

test("the workflow's providers and GPU types are the pod check's, after auto", () => {
  const { provider, gpu, community, check } = workflow.on.workflow_dispatch.inputs;
  assert.deepEqual(check?.options, ["suite", "pod", "openrouter"]);
  assert.deepEqual(provider?.options, [...PROVIDERS]);
  assert.equal(provider?.default, DEFAULT_PROVIDER);
  assert.deepEqual(gpu?.options, ["auto", ...GPU_TYPES]);
  assert.equal(gpu?.default, "auto");
  assert.equal(community?.default, true);
});

test("the workflow's generate inputs, vLLM swaps and OpenRouter kinds are the checks'", () => {
  const inputs = workflow.on.workflow_dispatch.inputs;
  assert.deepEqual(inputs["vllm-swap"]?.options, [...VLLM_SWAPS]);
  assert.equal(inputs["vllm-swap"]?.default, DEFAULT_VLLM_SWAP);
  assert.equal(DEFAULT_VLLM_SWAP, "sleep", "Codeman's own default since step 19");
  assert.deepEqual(inputs["generate-engine"]?.options, [...GENERATE_ENGINES]);
  assert.equal(inputs["generate-engine"]?.default, DEFAULT_GENERATE_ENGINE);
  assert.deepEqual(inputs["generate-settings"]?.options, [...GENERATE_SETTINGS]);
  assert.equal(inputs["generate-settings"]?.default, DEFAULT_GENERATE_SETTINGS);
  assert.equal(inputs["generate-kinds"]?.default, DEFAULT_GENERATE_KINDS.join(","));
  assert.equal(inputs["openrouter-kinds"]?.default, OPENROUTER_KINDS.join(","));
  // Each input reaches the pod check through its own variable, in the step that runs it.
  const run = workflow.jobs.pod?.steps.find((step) => step.run === "node e2e/live/pod.ts");
  for (const [input, variable] of [
    ["generate-kinds", "CODEMAN_POD_CHECK_GENERATE_KINDS"],
    ["generate-engine", "CODEMAN_POD_CHECK_GENERATE_ENGINE"],
    ["generate-settings", "CODEMAN_POD_CHECK_GENERATE_SETTINGS"],
    ["vllm-swap", "CODEMAN_POD_CHECK_VLLM_SWAP"],
  ]) {
    assert.equal(run?.env?.[variable as string], `\${{ inputs.${input} }}`, input);
  }
  // GitHub takes at most 25 inputs on a dispatch
  // (docs/web/github/events-that-trigger-workflows.md#workflow_dispatch).
  assert.ok(Object.keys(inputs).length <= 25);
});

test("the suite's matrix runs one job per profile group, every group of the runtime", () => {
  const group = workflow.jobs.suite?.strategy?.matrix?.group ?? "";
  const listed = /'(\[[^']*\])'/.exec(group)?.[1];
  assert.ok(listed, group);
  assert.deepEqual(JSON.parse(listed), [...PROFILE_GROUPS]);
});
