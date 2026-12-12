import assert from "node:assert/strict";
import { test } from "node:test";
import { keptLines, outputExcerpt } from "./family.ts";

test("a process's last lines, or a faulthandler's dump kept from its start", () => {
  const lines = Array.from({ length: 10 }, (_, index) => `line ${index}`);
  assert.deepEqual(keptLines(lines, ["line 10"], 3), ["line 8", "line 9", "line 10"]);
  const dump = [
    "Fatal Python error: Segmentation fault",
    "",
    "Thread 0x1 (most recent call first):",
  ];
  const frames = Array.from({ length: 5 }, (_, index) => `  File "a.py", line ${index} in f`);
  assert.deepEqual(keptLines(lines, [...dump, ...frames], 3), [...dump, ...frames]);
  // Lines after a dump's start beyond its bound go first.
  const long = Array.from({ length: 500 }, () => '  File "a.py", line 1 in f');
  assert.equal(keptLines([], [...dump, ...long], 3).length, 400);
});

test("a reason quotes the fault and the crashed thread's last calls, else the last 3 lines", () => {
  assert.equal(outputExcerpt(["a", "b", "c", "d"]), "b / c / d");
  // No thread is current, as when the fault hit a thread Python does not know: the first one's.
  assert.equal(
    outputExcerpt([
      "40%|████ | 2/5\rFatal Python error: Segmentation fault",
      "Thread 0x1 (most recent call first):",
      '  File "/v/lib/python3.12/site-packages/torch/cuda/__init__.py", line 372 in _lazy_init',
      "Extension modules: torch._C (total: 1)",
    ]),
    'Fatal Python error: Segmentation fault, most recent call first: File "torch/cuda/__init__.py", line 372 in _lazy_init',
  );
  assert.equal(
    outputExcerpt([
      "Fatal Python error: Aborted",
      "Current thread 0x1 (most recent call first):",
      "  <no Python frame>",
    ]),
    "Fatal Python error: Aborted, most recent call first: <no Python frame>",
  );
  assert.equal(
    outputExcerpt(["Fatal Python error: Segmentation fault"]),
    "Fatal Python error: Segmentation fault",
  );
});
