import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_FLOW } from "../pipeline.ts";
import { parseSettings } from "../settings.ts";
import type { Stage } from "../stages.ts";
import { profileStageWarnings, teamSizeWarnings } from "./select.ts";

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
  // A team's members and its merge agent are stages the pipeline runs.
  const team = parseSettings(
    "profiles:\n  - name: team\n    stages: [merge, image]\n    model: a/b",
  );
  assert.ok(team.ok);
  if (!team.ok) return;
  assert.deepEqual(
    profileStageWarnings([team.value], {
      order: ["plan", "route", "build", "review"],
      teams: { build: { members: ["code", "image"], dynamic: true } },
    }),
    [],
  );
});

test("warns of a team's agent that no settings serve at a size the team may run", () => {
  const layers = (text: string) => {
    const settings = parseSettings(text);
    assert.ok(settings.ok, settings.ok ? "" : settings.error);
    return settings.ok ? [settings.value] : [];
  };
  const flow = { teams: { build: { members: ["design", "code", "test"] as Stage[] } } };
  // Up to 3 stages at once: the team's 3 members and its merge agent are 4.
  const small = "profiles:\n  - name: small\n    max-stages: 3\n    model: a/b";
  assert.deepEqual(
    teamSizeWarnings(layers(small), flow).map((warning) => warning.split(" (")[0]),
    [
      "Team `build`: no settings serve its merge agent when it runs 4 stages at once, its merge agent included",
      "Team `build`: no settings serve its `design` member when it runs 4 stages at once, its merge agent included",
      "Team `build`: no settings serve its `code` member when it runs 4 stages at once, its merge agent included",
      "Team `build`: no settings serve its `test` member when it runs 4 stages at once, its merge agent included",
    ],
  );
  // A profile for larger teams, or a top-level model, fills the gap.
  const both = `${small}\n  - name: big\n    min-stages: 4\n    model: c/d`;
  assert.deepEqual(teamSizeWarnings(layers(both), flow), []);
  assert.deepEqual(teamSizeWarnings(layers(`model: e/f\n${small}`), flow), []);
  // A profile for teams of 4 or more only: smaller rounds have no settings.
  const large = "profiles:\n  - name: big\n    min-stages: 4\n    model: c/d";
  assert.match(
    teamSizeWarnings(layers(large), flow)[0] ?? "",
    /^Team `build`: no settings serve its merge agent when it runs 2 or 3 stages at once/,
  );
  // A bound above 10: a team of 3 members never reaches it, so its rounds have no settings.
  const huge = "profiles:\n  - name: huge\n    min-stages: 12\n    model: c/d";
  assert.match(
    teamSizeWarnings(layers(huge), flow)[0] ?? "",
    /^Team `build`: no settings serve its merge agent when it runs 2 or 3 or 4 stages at once/,
  );
  // A stage with no settings at any size is no team size's matter.
  const coderOnly = "profiles:\n  - name: coder\n    stages: [code]\n    model: a/b";
  assert.deepEqual(teamSizeWarnings(layers(coderOnly), flow), []);
});
