import assert from "node:assert/strict";
import { test } from "node:test";
import { previewLink, previewPath, sizeText, stageChanges } from "./preview.ts";

test("a task's preview folder is named after its plan", () => {
  assert.equal(
    previewPath("docs/plans/2026-12-06-add-a-limiter.md"),
    "docs/preview/2026-12-06-add-a-limiter",
  );
  const plan = "docs/plans/2026-12-06-add-a-limiter.md";
  assert.deepEqual(stageChanges("preview", { kind: "only", layers: [["docs/preview/**"]] }, plan), {
    kind: "only",
    layers: [["docs/preview/**"], ["/docs/preview/2026-12-06-add-a-limiter/**"]],
  });
  assert.deepEqual(stageChanges("preview", { kind: "none" }, plan), { kind: "none" });
  assert.deepEqual(stageChanges("code", { kind: "all" }, plan), { kind: "all" });
});

test("the report's links to files of the folder become Codeman's own, the others stay text", () => {
  const files = new Map([
    ["after.webp", { url: "https://p/after.webp", raw: "https://r/after.webp", size: 2048 }],
    ["shots/a.PNG", { url: "https://p/shots/a.PNG", raw: "https://r/shots/a.PNG" }],
    ["flow.mp4", { url: "https://p/flow.mp4", raw: "https://r/flow.mp4", size: 3 * 1024 * 1024 }],
  ]);
  const inert = (text: string) => text.replace(/[[\]]/g, "\\$&");
  const link = (target: string, image = true, label = "Label") =>
    previewLink(files, { image, label, target }, inert);
  assert.equal(link("after.webp"), "![Label](https://r/after.webp)");
  assert.equal(link("./after.webp"), "![Label](https://r/after.webp)");
  assert.equal(link("shots/a.PNG", true, " "), "![a.PNG](https://r/shots/a.PNG)");
  assert.equal(link("after.webp", false), "[Label](https://p/after.webp) (2 KB)");
  assert.equal(link("flow.mp4"), "[Label](https://p/flow.mp4) (video, 3.0 MB)");
  assert.equal(link("after.webp", true, "a [b]"), "![a \\[b\\]](https://r/after.webp)");
  for (const target of [
    "missing.webp",
    "../after.webp",
    "shots/../after.webp",
    "/after.webp",
    "https://x.test/after.webp",
    "after.webp?x=1",
    "after.webp#top",
    "shots//a.PNG",
    "after%2ewebp",
  ]) {
    assert.equal(link(target), undefined, target);
  }
});

test("sizes read in bytes, KB or MB", () => {
  assert.equal(sizeText(512), "512 B");
  assert.equal(sizeText(1536), "2 KB");
  assert.equal(sizeText(1024 * 1024 * 1.25), "1.3 MB");
});
