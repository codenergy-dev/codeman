import assert from "node:assert/strict";
import { test } from "node:test";
import type { Change } from "../collect.ts";
import { GITHUB } from "../platform/github/conventions.ts";
import { dropReasonText } from "../prompt.ts";
import { DEFAULTS } from "../settings.ts";
import type { TaskContext } from "../tasks.ts";
import { checksChanges, droppedChanges, podRuns, refusedPath } from "./agent.ts";

const task = {
  action: "implement",
  stage: "code",
  ignore: null,
  planPath: "docs/plans/2026-11-27-add-ci.md",
  settings: { ...DEFAULTS, model: "a/b", "max-files": 5, "max-file-bytes": 100 },
} satisfies Pick<TaskContext, "action" | "stage" | "ignore" | "planPath" | "settings">;

const file = (path: string, size = 10): Change => ({ path, status: "added", type: "file", size });

test("the fix pass checks the changes of the routed stages that commit them", () => {
  assert.equal(checksChanges(task), true);
  assert.equal(checksChanges({ action: "implement", stage: undefined }), true, "code, by default");
  for (const stage of ["web", "design", "test"] as const) {
    assert.equal(checksChanges({ action: "implement", stage }), true);
  }
  assert.equal(checksChanges({ action: "implement", stage: "review" }), false);
  assert.equal(checksChanges({ action: "plan" }), false);
  assert.equal(checksChanges({ action: "route" }), false);
});

test("finds the changes apply would drop, with apply's rules for the task", () => {
  const found = droppedChanges(task, GITHUB, [
    file(task.planPath),
    file("src/health.ts"),
    file(".github/workflows/tools-ci.yml"),
    file("AGENTS.md"),
    file("big.bin", 101),
    { path: "link", status: "added", type: "symlink" },
    { path: "docs/web/github/page.md", status: "added", type: "file", size: 10 },
  ]);
  assert.deepEqual(found, {
    dropped: [
      { path: "docs/web/github/page.md", reason: { kind: "web-docs" } },
      { path: ".github/workflows/tools-ci.yml", reason: { kind: "protected" } },
      { path: "AGENTS.md", reason: { kind: "protected" } },
      { path: "big.bin", reason: { kind: "too-large", max: 100 } },
      { path: "link", reason: { kind: "not-a-file" } },
    ],
  });
});

test("rules that re-allow workflows stage them, and only their deletion is dropped", () => {
  const ignore = "/.github/**\n!/.github/workflows/\n!/.github/workflows/**\n";
  const found = droppedChanges({ ...task, ignore }, GITHUB, [
    file(".github/workflows/ci.yml"),
    { path: ".github/workflows/codeman-task.yml", status: "deleted" },
  ]);
  assert.deepEqual(found, {
    dropped: [
      { path: ".github/workflows/codeman-task.yml", reason: { kind: "workflow-deletion" } },
    ],
  });
});

test("the web stage keeps to docs/web/ and the plan", () => {
  const found = droppedChanges({ ...task, stage: "web" }, GITHUB, [
    file(task.planPath),
    file("docs/web/github/page.md"),
    file("src/health.ts"),
  ]);
  assert.deepEqual(found, {
    dropped: [{ path: "src/health.ts", reason: { kind: "web-stage-only" } }],
  });
});

test("a run over max-files is told that nothing would be committed", () => {
  const found = droppedChanges(
    task,
    GITHUB,
    Array.from({ length: 6 }, (_, index) => file(`src/${index}.ts`)),
  );
  assert.deepEqual(found, {
    dropped: [],
    error: "The agent changed 6 files; the limit is 5 per run (`max-files`).",
  });
});

test("a tool's file is refused where apply would drop it", () => {
  const refused = refusedPath({ ...task, stage: "preview" }, GITHUB);
  assert.equal(refused("docs/preview/2026-11-27-add-ci/a.webp", 10), undefined);
  assert.equal(
    refused("src/a.webp", 10),
    "the preview stage changes only the paths its instructions allow, and the plan",
  );
  assert.equal(refused(".github/workflows/a.webp", 10), "workflows are not generated");
  const code = refusedPath(task, GITHUB);
  assert.equal(code("AGENTS.md", 10), dropReasonText({ kind: "protected" }));
  assert.equal(code("docs/a.webp", 101), "larger than 100 bytes (`max-file-bytes`)");
  const review = refusedPath({ ...task, stage: "review" }, GITHUB);
  assert.equal(review("docs/a.webp", 1), "the review stage's changes are discarded");
});

test("the step signs the life of its own run on a pod and of its tools' pods' runs, not of others", async () => {
  const urls: string[] = [];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    urls.push(`${String(url)} ${new Headers(init?.headers).get("authorization")}`);
    return new Response(JSON.stringify({ cost: 0, limit: 1, spent: false }));
  }) as typeof fetch;
  const pod = JSON.stringify({ mode: "pod", podId: "p1", nonce: "n", url: "https://p1" });
  const tools = [{ profiles: ["speech", "music"], baseUrl: "https://p2/v1", token: "t2" }];
  const runs = podRuns(
    { name: "the run", handle: pod, baseUrl: "https://p1/v1", token: "t1" },
    tools,
    fetchFn,
  );
  assert.deepEqual(
    runs.map((run) => run.name),
    ["the run", "the run on the pod of speech, music"],
  );
  for (const run of runs) await run.read(AbortSignal.timeout(1_000));
  assert.deepEqual(urls, ["https://p1/run Bearer t1", "https://p2/run Bearer t2"]);
  // OpenRouter's and Serverless's runs have no pod: their tools' pods still sign.
  const serverless = JSON.stringify({ mode: "serverless", endpoint: "e", url: "https://q" });
  for (const handle of ["sk-hash", serverless]) {
    assert.deepEqual(
      podRuns({ name: "the run", handle, baseUrl: "", token: "t1" }, tools, fetchFn).map(
        (run) => run.name,
      ),
      ["the run on the pod of speech, music"],
    );
  }
  assert.deepEqual(podRuns({ name: "the run", handle: "", baseUrl: "", token: "" }, []), []);
});
