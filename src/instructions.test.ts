import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  blobSha,
  builtInStage,
  builtInStages,
  fileBytesLimit,
  fillPlaceholders,
  instructionsOf,
  narrow,
  nodeChangeScope,
  parseStageFile,
  resolveStages,
  type StageReaders,
  stageFromFile,
} from "./instructions.ts";
import { outputLimits, parseStageOutput } from "./output.ts";
import { GITHUB } from "./platform/github/conventions.ts";
import { checkChanges, stagePolicy } from "./policy.ts";
import { DEFAULTS } from "./settings.ts";
import { customStates, MEDIA_STAGES, type MediaStage, STAGES, stageState } from "./stages.ts";
import { stateOf } from "./state.ts";

const SHOWCASE = `---
label: codeman:showcasing
changes:
  - docs/preview/**
outputs:
  summary:
    type: string
    max: 300
    required: true
  ready:
    type: boolean
---
Render a showcase of the documentation in \`docs/preview/\`.
`;

const repository = (path: string) => ({ text: SHOWCASE, path, kind: "repository" as const });

test("every built-in stage is published with the contract its machinery needs", () => {
  const stages = builtInStages();
  assert.deepEqual(Object.keys(stages), [...STAGES]);
  for (const name of STAGES) {
    const { contract, body, source } = stages[name];
    assert.equal(contract.label, `codeman:${stageState(name)}`);
    assert.ok(body.length > 100, name);
    assert.deepEqual(source.path, `stages/${name}.md`);
    assert.match(source.sha, /^[0-9a-f]{40}$/);
  }
  assert.deepEqual(stages.plan.contract.changes, { kind: "plan" });
  assert.deepEqual(stages.route.contract.changes, { kind: "none" });
  assert.deepEqual(stages.review.contract.changes, { kind: "none" });
  assert.deepEqual(stages.web.contract.changes, { kind: "only", layers: [["docs/web/**"]] });
  assert.deepEqual(stages.code.contract.changes, { kind: "all" });
  assert.deepEqual(stages.review.contract.statuses, [
    "done",
    "changes",
    "partial",
    "blocked",
    "decisions",
  ]);
  assert.deepEqual(stages.design.contract.statuses, [
    "done",
    "skipped",
    "partial",
    "blocked",
    "decisions",
  ]);
  for (const name of ["web", "design", "code", "test", "review"] as const) {
    assert.ok(stages[name].contract.routed && stages[name].contract.description, name);
  }
  assert.ok(!stages.plan.contract.routed && !stages.route.contract.routed);
});

test("a blob SHA is git's", () => {
  const dir = mkdtempSync(join(tmpdir(), "codeman-blob-"));
  try {
    const file = join(dir, "a.md");
    writeFileSync(file, SHOWCASE);
    const sha = execFileSync("git", ["hash-object", file], { encoding: "utf8" }).trim();
    assert.equal(blobSha(SHOWCASE), sha);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stage of the repository's own gets its contract from its front matter", () => {
  const made = stageFromFile("showcase", repository(".codeman/stages/showcase.md"));
  assert.ok(made.ok, made.ok ? "" : made.errors.join("\n"));
  if (!made.ok) return;
  const { contract, body, source } = made.value;
  assert.equal(contract.kind, "work");
  assert.equal(contract.label, "codeman:showcasing");
  assert.equal(contract.routed, false);
  assert.deepEqual(contract.changes, { kind: "only", layers: [["docs/preview/**"]] });
  assert.deepEqual(contract.statuses, ["done", "skipped", "partial", "blocked"]);
  assert.deepEqual(contract.outputs.summary, { type: "string", max: 300, required: true });
  assert.deepEqual(contract.outputs.ready, { type: "boolean", required: false });
  assert.match(body, /^Render a showcase/);
  assert.deepEqual(source, {
    kind: "repository",
    path: ".codeman/stages/showcase.md",
    sha: blobSha(SHOWCASE),
  });
  // Without a front matter: every default, and the label its name gives.
  const plain = stageFromFile("lint", { text: "Lint it.", path: "x.md", kind: "explicit" });
  assert.ok(plain.ok && plain.value.contract.label === "codeman:lint");
});

test("refuses a malformed front matter, naming the file and the line", () => {
  const errors = (text: string, name = "showcase") => {
    const made = stageFromFile(name, { text, path: "p.md", kind: "repository" });
    assert.ok(!made.ok, "expected a refusal");
    return made.ok ? "" : made.errors.join("\n");
  };
  assert.match(errors("---\nlabel: showcasing\n---\nx"), /p\.md, line 2: `label` is `codeman:`/);
  assert.match(errors("---\nlabel: codeman:coding\n---\nx"), /one of Codeman's own state labels/);
  assert.match(errors("---\ncolor: red\n---\nx"), /line 2: `color` is not a field of a stage/);
  assert.match(errors("---\nstatuses: [done, changes]\n---\nx"), /not `changes`/);
  assert.match(
    errors("---\nstatuses: [done, skipped]\n---\nx"),
    /always reports done, partial, blocked; `partial`, `blocked` is missing/,
  );
  assert.match(errors("---\nrouted: true\n---\nx"), /a routed stage needs a `description`/);
  assert.match(errors("---\nchanges: plan\n---\nx"), /`changes` is `all`, `none`, or a list/);
  assert.match(
    errors("---\nextends: codeman/code\n---\nx"),
    /no built-in stage, so it extends none/,
  );
  assert.match(errors("---\nlabel: codeman:a\n---\n"), /line 1: it has no instructions/);
  assert.match(errors("---\nlabel: codeman:a\nx"), /line 1: the front matter has no closing/);
  assert.match(errors("---\nroute: [a\n---\nx"), /p\.md, line 2:/);
  // Declared outputs.
  const output = (lines: string) => errors(`---\noutputs:\n  a:\n${lines}\n---\nx`);
  assert.match(output("    type: string"), /line 3: output `a`: `max` is a whole number/);
  assert.match(
    output("    type: text"),
    /`type` is `string`, `boolean`, `number`, `enum` or `list`/,
  );
  assert.match(output("    type: enum"), /`values` lists 1 to 20 values/);
  assert.match(output("    type: list\n    items: string\n    max: 10"), /`max-items` is/);
  assert.match(output("    type: list\n    max-items: 3\n    items: map"), /`string` or `enum`/);
  assert.match(output("    type: boolean\n    max: 3"), /`max` does not apply to its type/);
  assert.match(
    errors("---\noutputs:\n  report:\n    type: boolean\n---\nx"),
    /neither `report` nor `route`/,
  );
  assert.match(
    errors(
      "---\noutputs:\n  a:\n    type: string\n    max: 4000\n  b:\n    type: list\n    items: string\n    max: 4000\n    max-items: 2\n---\nx",
    ),
    /the record keeps at most 8000/,
  );
});

test("a repository's file of a built-in only narrows its contract; extends adds to its body", () => {
  const code = builtInStage("code");
  const override = stageFromFile("code", {
    text: "---\nchanges:\n  - src/**\nstatuses: [done, partial, blocked]\n---\nOnly the code.",
    path: ".codeman/stages/code.md",
    kind: "repository",
  });
  assert.ok(override.ok, override.ok ? "" : override.errors.join("\n"));
  if (override.ok) {
    assert.equal(override.value.body, "Only the code.");
    assert.equal(override.value.contract.label, "codeman:coding");
    assert.deepEqual(override.value.contract.changes, { kind: "only", layers: [["src/**"]] });
    assert.deepEqual(override.value.contract.statuses, ["done", "partial", "blocked"]);
    assert.ok(override.value.contract.narrowed);
    assert.equal(override.value.source.extends, undefined);
  }
  const extended = stageFromFile("code", {
    text: "---\nextends: codeman/code\n---\nAlso run `make lint`.",
    path: ".codeman/stages/code.md",
    kind: "repository",
  });
  assert.ok(extended.ok);
  if (extended.ok) {
    assert.equal(extended.value.body, `${code.body}\n\nAlso run \`make lint\`.`);
    assert.deepEqual(extended.value.contract, code.contract);
    assert.deepEqual(extended.value.source.extends, {
      path: code.source.path,
      sha: code.source.sha,
    });
  }
  const errors = (name: string, front: string) => {
    const made = stageFromFile(name, {
      text: `---\n${front}\n---\nx`,
      path: "f.md",
      kind: "repository",
    });
    return made.ok ? "" : made.errors.join("\n");
  };
  assert.match(
    errors("code", "extends: codeman/test"),
    /extends only the built-in of its own stage/,
  );
  assert.match(
    errors("code", "label: codeman:building"),
    /the code stage's label is `codeman:coding`/,
  );
  assert.match(errors("web", "routed: false"), /whether the web stage is routed is Codeman's/);
  assert.match(errors("image", "routed: false"), /whether the image stage is routed is Codeman's/);
  assert.match(errors("docs", "routed: true"), /whether the docs stage is routed is Codeman's/);
  assert.match(errors("review", "changes:\n  - src/**"), /review stage's changes are Codeman's/);
  assert.match(errors("plan", "changes: all"), /the plan only/);
  assert.match(errors("code", "statuses: [done, partial, blocked, decisions]"), /narrows them/);
  assert.match(
    errors("review", "statuses: [done, partial, blocked]"),
    /always reports done, changes/,
  );
  assert.match(errors("route", "statuses: [done, partial, blocked]"), /reports no status/);
  assert.match(errors("plan", "outputs:\n  a:\n    type: boolean"), /declares no outputs/);
  // A working built-in may declare outputs of its own.
  assert.equal(errors("code", "outputs:\n  risk:\n    type: enum\n    values: [low, high]"), "");
});

test("narrowing never widens: every layer must allow a path, and none wins", () => {
  const only = (...patterns: string[]) => ({ kind: "only" as const, layers: [patterns] });
  assert.deepEqual(narrow({ kind: "all" }, only("a/**")), only("a/**"));
  assert.deepEqual(narrow(only("a/**"), only("a/b/**")), {
    kind: "only",
    layers: [["a/**"], ["a/b/**"]],
  });
  assert.deepEqual(narrow(only("a/**"), { kind: "none" }), { kind: "none" });
  assert.deepEqual(narrow({ kind: "plan" }, only("a/**")), { kind: "plan" });
  assert.deepEqual(nodeChangeScope("docs/a/**\n  docs/b/**"), only("docs/a/**", "docs/b/**"));
  assert.deepEqual(nodeChangeScope("none"), { kind: "none" });
  assert.equal(nodeChangeScope("  "), undefined);
});

/** A task, as the change policy reads it. */
const task = {
  ignore: null,
  planPath: "docs/plans/p.md",
  settings: { "max-files": 10, "max-file-bytes": 1000 },
};

test("the change policy drops what the stage's contract does not allow, but keeps the plan", () => {
  const change = (path: string) => ({
    path,
    status: "added" as const,
    type: "file" as const,
    size: 1,
  });
  const manifest = {
    version: 1,
    harness: "h",
    exitCode: 0,
    timedOut: false,
    changes: ["docs/preview/a.html", "docs/preview/b/c.png", "src/a.ts", "docs/plans/p.md"].map(
      change,
    ),
  };
  const checked = checkChanges(
    manifest,
    stagePolicy(task, "showcase", GITHUB.workflows, {
      kind: "only",
      layers: [["docs/preview/**"], ["docs/preview/*.html", "docs/plans/*"]],
    }),
  );
  assert.ok(checked.ok);
  if (!checked.ok) return;
  assert.deepEqual(
    checked.value.accepted.map((one) => one.path),
    ["docs/preview/a.html", "docs/plans/p.md"],
  );
  assert.deepEqual(checked.value.dropped, [
    { path: "docs/preview/b/c.png", reason: { kind: "stage-only", stage: "showcase" } },
    { path: "src/a.ts", reason: { kind: "stage-only", stage: "showcase" } },
  ]);
  // The rules still apply within what the stage may change, and nothing of a stage that commits none.
  const hard = checkChanges(
    { ...manifest, changes: [change(".codeman/x.md")] },
    stagePolicy(task, "showcase", GITHUB.workflows, { kind: "only", layers: [["**"]] }),
  );
  assert.deepEqual(hard.ok && hard.value.dropped[0]?.reason, { kind: "codeman-settings" });
  const none = checkChanges(
    manifest,
    stagePolicy(task, "notes", GITHUB.workflows, { kind: "none" }),
  );
  assert.equal(none.ok && none.value.accepted.length, 0);
  // Only the web stage changes docs/web/, whatever a custom stage's contract says.
  const web = checkChanges(
    { ...manifest, changes: [change("docs/web/a/b.md")] },
    stagePolicy(task, "showcase", GITHUB.workflows, { kind: "only", layers: [["docs/**"]] }),
  );
  assert.deepEqual(web.ok && web.value.dropped[0]?.reason, { kind: "web-docs" });
});

test("`max-bytes` caps what a run commits, and a file of a built-in may only lower it", () => {
  const preview = builtInStage("preview");
  assert.equal(preview.contract.maxBytes, 4 * 1024 * 1024);
  assert.equal(preview.contract.label, "codeman:preview");
  assert.equal(preview.contract.routed, false);
  assert.deepEqual(preview.contract.statuses, ["done", "partial", "blocked"]);
  const file = (name: string, front: string) =>
    stageFromFile(name, {
      text: `---\n${front}\n---\nDo it.`,
      path: "p.md",
      kind: "repository",
    });
  const lowered = file("preview", "max-bytes: 1000");
  assert.equal(lowered.ok && lowered.value.contract.maxBytes, 1000);
  const raised = file("preview", "max-bytes: 9999999");
  assert.match(
    raised.ok ? "" : raised.errors.join(),
    /p\.md, line 2: the preview stage commits at most 4194304 bytes a run; a file may lower `max-bytes`, not raise it/,
  );
  const own = file("lint", "max-bytes: 5");
  assert.equal(own.ok && own.value.contract.maxBytes, 5);
  for (const wrong of ["0", "-1", "1.5", "lots", String(64 * 1024 * 1024 + 1)]) {
    const made = file("lint", `max-bytes: ${wrong}`);
    assert.match(made.ok ? "" : made.errors.join(), /`max-bytes` is a whole number of bytes/);
  }
  const none = file("lint", "changes: none\nmax-bytes: 5");
  assert.match(
    none.ok ? "" : none.errors.join(),
    /commits nothing .* so `max-bytes` does not apply/,
  );
  const review = file("review", "max-bytes: 5");
  assert.match(review.ok ? "" : review.errors.join(), /the review stage commits nothing/);

  // The kept files count, but the plan, deletions and dropped files do not.
  const change = (path: string, size: number) => ({
    path,
    status: "added" as const,
    type: "file" as const,
    size,
  });
  const manifest = (changes: object[]) => ({
    version: 1,
    harness: "h",
    exitCode: 0,
    timedOut: false,
    changes,
  });
  const policy = stagePolicy(task, "lint", GITHUB.workflows, { kind: "all" }, 100);
  const within = checkChanges(
    manifest([
      change("a.txt", 60),
      change("b.txt", 40),
      change(task.planPath, 500),
      change(".codeman/x", 500),
      { path: "c.txt", status: "deleted" },
    ]),
    policy,
  );
  assert.ok(within.ok, within.ok ? "" : within.error);
  const over = checkChanges(manifest([change("a.txt", 60), change("b.txt", 41)]), policy);
  assert.equal(
    over.ok ? "" : over.error,
    "The agent's files hold 101 bytes together; the lint stage commits at most 100 per run (`max-bytes`). Make them smaller, or remove some.",
  );
});

test("`max-file-bytes` replaces the setting for a stage, up to 64 MiB, and a built-in's file may only lower it", () => {
  const file = (name: string, front: string) =>
    stageFromFile(name, {
      text: `---\n${front}\n---\nDo it.`,
      path: "p.md",
      kind: "repository",
    });
  const own = file("lint", "max-file-bytes: 5000");
  assert.equal(own.ok && own.value.contract.maxFileBytes, 5000);
  assert.equal(own.ok && fileBytesLimit(own.value.contract, task.settings), 5000);
  assert.equal(fileBytesLimit(builtInStage("code").contract, task.settings), 1000);
  for (const wrong of ["0", "-1", "1.5", "lots", String(64 * 1024 * 1024 + 1)]) {
    const made = file("lint", `max-file-bytes: ${wrong}`);
    assert.match(
      made.ok ? "" : made.errors.join(),
      /p\.md, line 2: `max-file-bytes` is a whole number of bytes, from 1 to 67108864/,
    );
  }
  const none = file("lint", "changes: none\nmax-file-bytes: 5");
  assert.match(
    none.ok ? "" : none.errors.join(),
    /commits nothing .* so `max-file-bytes` does not apply/,
  );
  const review = file("review", "max-file-bytes: 5");
  assert.match(review.ok ? "" : review.errors.join(), /the review stage commits nothing/);
  const over = file("lint", "max-bytes: 100\nmax-file-bytes: 101");
  assert.match(
    over.ok ? "" : over.errors.join(),
    /p\.md, line 3: `max-file-bytes` \(101\) is more than the 100 bytes a run commits at most/,
  );
  // The video stage's file limit is 64 MiB: a file lowers it, never raises it.
  const lowered = file("video", "max-file-bytes: 1000");
  assert.equal(lowered.ok && lowered.value.contract.maxFileBytes, 1000);
  const raised = file("image", `max-file-bytes: ${64 * 1024 * 1024}`);
  assert.match(
    raised.ok ? "" : raised.errors.join(),
    /the image stage commits files of at most 16777216 bytes; a file may lower `max-file-bytes`, not raise it/,
  );
  // And the change policy drops a file over it, whatever the setting says.
  const policy = stagePolicy(task, "lint", GITHUB.workflows, { kind: "all" }, undefined, 2000);
  const checked = checkChanges(
    {
      version: 1,
      harness: "h",
      exitCode: 0,
      timedOut: false,
      changes: [1500, 2001].map((size, index) => ({
        path: `f${index}.bin`,
        status: "added",
        type: "file",
        size,
      })),
    },
    policy,
  );
  assert.deepEqual(checked.ok && checked.value.accepted.map((one) => one.path), ["f0.bin"]);
  assert.deepEqual(checked.ok && checked.value.dropped[0]?.reason, {
    kind: "too-large",
    max: 2000,
  });
});

test("the media stages change their media only, with the limits of their files", () => {
  const limits: Record<MediaStage, [number, number]> = {
    image: [16 * 1024 * 1024, 64 * 1024 * 1024],
    video: [64 * 1024 * 1024, 64 * 1024 * 1024],
    audio: [16 * 1024 * 1024, 64 * 1024 * 1024],
    "model-3d": [64 * 1024 * 1024, 64 * 1024 * 1024],
  };
  const kept: Record<MediaStage, string[]> = {
    image: ["assets/a.webp", "b.png", "c/d.jpg", "e.jpeg"],
    video: ["assets/a.mp4", "assets/a-first-frame.webp"],
    audio: ["assets/a.opus", "b.ogg", "c.mp3", "d.wav"],
    "model-3d": ["models/lamp.glb", "models/lamp.webp"],
  };
  const dropped = ["src/a.ts", "README.md", "assets/a.gif", ".codeman/x.webp"];
  for (const name of Object.keys(MEDIA_STAGES) as MediaStage[]) {
    const { contract, body } = builtInStage(name);
    assert.equal(contract.label, `codeman:${name}`);
    // Routed, so its description is what the route reads (decision 3 of the plan for media stages
    // in teams).
    assert.equal(contract.routed, true);
    assert.ok(contract.description, name);
    assert.deepEqual(contract.statuses, ["done", "skipped", "partial", "blocked"]);
    assert.deepEqual([contract.maxFileBytes, contract.maxBytes], limits[name], name);
    assert.match(body, /`media_generate_/, name);
    // Without its tools, it makes the media by other means, or says which tools would help.
    assert.match(body, /Without your|Without a tool/, name);
    assert.match(body, /headless Chrome|`ffmpeg`|`espeak-ng`/, name);
    assert.match(body, /name the tools that would help/, name);
    const checked = checkChanges(
      {
        version: 1,
        harness: "h",
        exitCode: 0,
        timedOut: false,
        changes: [...kept[name], ...dropped].map((path) => ({
          path,
          status: "added",
          type: "file",
          size: 1,
        })),
      },
      stagePolicy(task, name, GITHUB.workflows, contract.changes),
    );
    assert.deepEqual(checked.ok && checked.value.accepted.map((one) => one.path), kept[name]);
    assert.deepEqual(checked.ok && checked.value.dropped.map((one) => one.path), dropped);
  }
});

test("the assets stage changes the media formats widely used across fields, and routes", () => {
  const { contract, body } = builtInStage("assets");
  assert.equal(contract.label, "codeman:assets");
  assert.equal(contract.routed, true);
  assert.ok(contract.description);
  assert.deepEqual(contract.statuses, ["done", "skipped", "partial", "blocked"]);
  assert.deepEqual(
    [contract.maxFileBytes, contract.maxBytes],
    [64 * 1024 * 1024, 64 * 1024 * 1024],
  );
  // Every pattern names one extension, at any depth: none of code or configuration.
  assert.equal(contract.changes.kind, "only");
  const patterns = contract.changes.kind === "only" ? contract.changes.layers.flat() : [];
  assert.equal(patterns.length, 128);
  assert.ok(
    patterns.every((pattern) => /^\*\.[a-z0-9]+$/.test(pattern)),
    patterns.join(" "),
  );
  assert.equal(new Set(patterns).size, patterns.length, "no extension twice");
  for (const ambiguous of ["json", "bin", "pdf", "ts", "tsx", "mod", "xml", "html", "zip"]) {
    assert.ok(!patterns.includes(`*.${ambiguous}`), ambiguous);
  }
  const kept = [
    "assets/hero.webp",
    "icons/search.svg",
    "fonts/inter.woff2",
    "textures/stone.ktx2",
    "grade.cube",
    "clips/intro.mov",
    "captions/intro.vtt",
    "sfx/click.flac",
    "music/theme.mid",
    "models/lamp.glb",
    "scenes/room.usdz",
    "levels/one.tmx",
    "anim/loader.lottie",
    "source/hero.psd",
  ];
  const dropped = ["src/a.ts", "README.md", "data.json", "model.bin", "doc.pdf", "page.html"];
  const checked = checkChanges(
    {
      version: 1,
      harness: "h",
      exitCode: 0,
      timedOut: false,
      changes: [...kept, ...dropped].map((path) => ({
        path,
        status: "added",
        type: "file",
        size: 1,
      })),
    },
    stagePolicy(
      { ...task, settings: { ...task.settings, "max-files": 100 } },
      "assets",
      GITHUB.workflows,
      contract.changes,
    ),
  );
  assert.deepEqual(checked.ok && checked.value.accepted.map((one) => one.path), kept);
  assert.deepEqual(checked.ok && checked.value.dropped.map((one) => one.path), dropped);
  // It reads the team's requests, chooses between a tool and other means, and keeps its scripts
  // out of the repository.
  assert.match(body, /team's chat/);
  assert.match(body, /`media_generate_image`/);
  assert.match(body, /\*\*Other means\*\*/);
  assert.match(body, /temporary directory, never in the repository/);
  assert.match(body, /name the tools that would help/);
});

test("the preview stage changes only its task's folder, named after the plan", () => {
  const files = [
    "docs/preview/2026-12-06-add-a-limiter/README.md",
    "docs/preview/2026-12-06-add-a-limiter/shots/after.webp",
    "docs/preview/2026-11-01-other/after.webp",
    "docs/preview/README.md",
    "src/a.ts",
  ];
  const checked = checkChanges(
    {
      version: 1,
      harness: "h",
      exitCode: 0,
      timedOut: false,
      changes: files.map((path) => ({ path, status: "added", type: "file", size: 1 })),
    },
    stagePolicy(
      { ...task, planPath: "docs/plans/2026-12-06-add-a-limiter.md" },
      "preview",
      GITHUB.workflows,
      builtInStage("preview").contract.changes,
    ),
  );
  assert.ok(checked.ok);
  assert.deepEqual(checked.ok && checked.value.accepted.map((one) => one.path), files.slice(0, 2));
  assert.deepEqual(checked.ok && checked.value.dropped.map((one) => one.path), files.slice(2));
});

test("the docs stage changes documentation only, and of the plans only its own", () => {
  const docs = builtInStage("docs");
  assert.equal(docs.contract.label, "codeman:docs");
  assert.equal(docs.contract.routed, false);
  assert.deepEqual(docs.contract.statuses, ["done", "skipped", "partial", "blocked"]);
  const kept = [
    "docs/plans/2026-12-07-add-a-limiter.md",
    "docs/tasks/limits.md",
    "docs/diagrams/limits.svg",
    "README.md",
    "packages/a/README.md",
    "guide/intro.mdx",
    "manual/index.rst",
    "manual/setup.adoc",
  ];
  const dropped = [
    "docs/plans/2026-11-01-other.md",
    "docs/preview/2026-11-01-other/README.md",
    "docs/web/a/b.md",
    "src/a.ts",
    "requirements.txt",
    ".codeman/stages/docs.md",
  ];
  const checked = checkChanges(
    {
      version: 1,
      harness: "h",
      exitCode: 0,
      timedOut: false,
      changes: [...kept, ...dropped].map((path) => ({
        path,
        status: "added",
        type: "file",
        size: 1,
      })),
    },
    stagePolicy(
      { ...task, planPath: "docs/plans/2026-12-07-add-a-limiter.md" },
      "docs",
      GITHUB.workflows,
      docs.contract.changes,
    ),
  );
  assert.ok(checked.ok, checked.ok ? "" : checked.error);
  assert.deepEqual(checked.ok && checked.value.accepted.map((one) => one.path), kept);
  assert.deepEqual(checked.ok && checked.value.dropped.map((one) => one.path), dropped);
  // A repository's file narrows the list, and cannot widen it.
  const narrowed = stageFromFile("docs", {
    text: "---\nchanges:\n  - docs/**\n---\nDo it.",
    path: "d.md",
    kind: "repository",
  });
  assert.ok(narrowed.ok, narrowed.ok ? "" : narrowed.errors.join());
  assert.deepEqual(narrowed.ok && narrowed.value.contract.changes, {
    kind: "only",
    layers: [(docs.contract.changes as { layers: string[][] }).layers[0], ["docs/**"]],
  });
});

test("declared outputs are validated strictly: types, required ones, cuts and refusals", () => {
  const made = stageFromFile("showcase", repository("p.md"));
  assert.ok(made.ok);
  if (!made.ok) return;
  const limits = outputLimits(DEFAULTS);
  const parse = (outputs: unknown) =>
    parseStageOutput(
      JSON.stringify({ status: "done", summary: "s", outputs }),
      "showcase",
      made.value.contract,
      limits,
      GITHUB.workflows,
    );
  const good = parse({ summary: "Looks good.", ready: true });
  assert.ok(good.ok && good.value.outputs.summary === "Looks good." && good.value.outputs.ready);
  const long = parse({ summary: "x".repeat(700) });
  assert.ok(long.ok);
  assert.deepEqual(long.ok && long.value.cuts, [
    { field: "outputs.summary", length: 700, limit: 300 },
  ]);
  const refused = (outputs: unknown, error: RegExp) => {
    const parsed = parse(outputs);
    assert.ok(!parsed.ok);
    assert.match(parsed.ok ? "" : parsed.error, error);
  };
  refused(undefined, /outputs must hold summary/);
  refused({ ready: true }, /outputs\.summary is required/);
  refused({ summary: "s", ready: "yes" }, /outputs\.ready must be true or false/);
  refused({ summary: "s", extra: 1 }, /outputs has extra, which this stage does not declare/);
  refused([1], /outputs must be an object/);

  const typed = stageFromFile("audit", {
    text: "---\noutputs:\n  score:\n    type: number\n  level:\n    type: enum\n    values: [low, high]\n  pages:\n    type: list\n    items: string\n    max: 20\n    max-items: 2\n  tags:\n    type: list\n    items: enum\n    values: [a, b]\n    max-items: 2\n---\nAudit.",
    path: "a.md",
    kind: "repository",
  });
  assert.ok(typed.ok, typed.ok ? "" : typed.errors.join("\n"));
  if (!typed.ok) return;
  const audit = (outputs: unknown) =>
    parseStageOutput(
      JSON.stringify({ status: "done", summary: "s", outputs }),
      "audit",
      typed.value.contract,
      limits,
      GITHUB.workflows,
    );
  const all = audit({ score: 3.5, level: "low", pages: ["a"], tags: ["a", "b"] });
  assert.deepEqual(all.ok && all.value.outputs, {
    score: 3.5,
    level: "low",
    pages: ["a"],
    tags: ["a", "b"],
  });
  assert.ok(!audit({ score: "3" }).ok);
  assert.ok(!audit({ level: "mid" }).ok);
  assert.ok(!audit({ pages: ["a", "b", "c"] }).ok);
  assert.ok(!audit({ tags: ["c"] }).ok);
  // A custom stage never reports `changes`, which is review's.
  const changes = parseStageOutput(
    JSON.stringify({ status: "changes", summary: "s", reason: "r", outputs: { summary: "s" } }),
    "showcase",
    made.value.contract,
    limits,
    GITHUB.workflows,
  );
  assert.ok(!changes.ok);
});

test("resolves each node's instructions: explicit, then the repository's, then the built-in", async () => {
  const files: Record<string, string> = {
    ".codeman/stages/showcase.md": SHOWCASE,
    ".codeman/stages/code.md": "---\nextends: codeman/code\n---\nAlso lint.",
    "shared/strict-test.md": "---\nextends: codeman/test\n---\nBe strict.",
  };
  const remote: Record<string, string> = {
    "organization-a/repository-a/stages/notes.md@main": "Write release notes.",
  };
  const reads: string[] = [];
  const readers: StageReaders = {
    repository: async (path) => {
      reads.push(path);
      return files[path];
    },
    public: async (owner, repo, ref, path) => remote[`${owner}/${repo}/${path}@${ref}`],
  };
  const resolved = await resolveStages(
    [
      { stage: "plan", at: "p, line 1" },
      { stage: "code", at: "p, line 2" },
      {
        stage: "test",
        at: "p, line 3",
        instructions: { value: "shared/strict-test.md", at: "p, line 4" },
      },
      {
        stage: "notes",
        at: "p, line 5",
        instructions: {
          value: "organization-a/repository-a/stages/notes.md@main",
          at: "p, line 6",
        },
        changes: { value: "CHANGELOG.md", at: "p, line 7" },
      },
      { stage: "showcase", at: "p, line 8" },
    ],
    readers,
  );
  assert.ok(resolved.ok, resolved.ok ? "" : resolved.errors.join("\n"));
  if (!resolved.ok) return;
  assert.equal(resolved.value.plan?.source.kind, "built-in");
  assert.equal(resolved.value.code?.source.kind, "repository");
  assert.ok(resolved.value.code?.source.extends);
  assert.equal(resolved.value.test?.source.kind, "explicit");
  assert.match(resolved.value.test?.body ?? "", /Be strict\.$/);
  assert.equal(
    resolved.value.notes?.source.path,
    "organization-a/repository-a/stages/notes.md@main",
  );
  assert.deepEqual(resolved.value.notes?.contract.changes, {
    kind: "only",
    layers: [["CHANGELOG.md"]],
  });
  assert.equal(resolved.value.showcase?.contract.label, "codeman:showcasing");
  assert.match(resolved.warnings.join(), /pinned to `main`, not to a full commit SHA/);
  // An explicit file is read instead of the repository's convention.
  assert.ok(!reads.includes(".codeman/stages/test.md"));
  const flow = { stages: resolved.value };
  assert.deepEqual(customStates(flow), ["notes", "showcasing"]);
  assert.deepEqual(stateOf(["codeman:showcasing"], customStates(flow)), {
    ok: true,
    state: "showcasing",
  });
  assert.equal(stageState("showcase", flow), "showcasing");

  const refused = await resolveStages(
    [
      { stage: "lint", at: "p, line 9" },
      { stage: "code", at: "p, line 10", instructions: { value: "../x.md", at: "p, line 11" } },
      { stage: "test", at: "p, line 12", instructions: { value: "gone.md", at: "p, line 13" } },
      { stage: "review", at: "p, line 14", changes: { value: "src/**", at: "p, line 15" } },
    ],
    readers,
  );
  assert.ok(!refused.ok);
  const text = refused.ok ? "" : refused.errors.join("\n");
  assert.match(text, /p, line 9: the lint stage has no instructions/);
  assert.match(text, /p, line 11: the code node's `instructions` are a Markdown file/);
  assert.match(
    text,
    /p, line 13: the test node's instructions `gone\.md` are not on the default branch/,
  );
  assert.match(text, /p, line 15: the review stage's changes are discarded/);
});

test("placeholders stand for this run's values; others are left as they are", () => {
  assert.equal(
    fillPlaceholders("`git diff origin/{{default-branch}}...HEAD` {{unknown}} {{ inputs.task }}", {
      "default-branch": "main",
    }),
    "`git diff origin/main...HEAD` {{unknown}} {{ inputs.task }}",
  );
  assert.equal(instructionsOf(undefined, "code"), builtInStage("code"));
  assert.throws(
    () => instructionsOf({ stages: {} }, "showcase"),
    /no instructions for the showcase/,
  );
});

test("a front matter is optional, and a file without one is all body", () => {
  const file = parseStageFile("Just do it.\n", "a.md");
  assert.deepEqual(file, { ok: true, value: { front: {}, body: "Just do it." } });
});
