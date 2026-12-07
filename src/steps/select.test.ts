import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_FLOW } from "../pipeline.ts";
import { parseSettings } from "../settings.ts";
import { profileStageWarnings } from "./select.ts";

test("warns of a profile that names a stage the pipeline has no node for", () => {
  const settings = parseSettings(
    "profiles:\n  - name: cheap\n    stages: [showcase, code]\n    model: a/b",
  );
  assert.ok(settings.ok);
  if (!settings.ok) return;
  assert.deepEqual(profileStageWarnings([settings.value], DEFAULT_FLOW), [
    "Profile `cheap` names the stage `showcase`, which is no node of the pipeline: it serves nothing here.",
  ]);
  assert.deepEqual(
    profileStageWarnings([settings.value], { order: [...DEFAULT_FLOW.order, "showcase"] }),
    [],
  );
});
