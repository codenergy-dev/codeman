import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { COMMIT_PLACEHOLDER } from "../../src/action.ts";
import type { Pipeline } from "./scenario/schema.ts";

/**
 * Codeman's workflow files as the e2e suite installs them: its reusable workflows in Codeman's
 * repository, and the templates in a target repository, with Codeman's commit pinned where the
 * templates hold the placeholder, as setup.md says to do.
 */

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Codeman's reusable workflows, which the templates call, by path in its repository. */
export const CODEMAN_WORKFLOWS = [
  ".github/workflows/select.yml",
  ".github/workflows/stage.yml",
  ".github/workflows/check.yml",
  ".github/workflows/team.yml",
];

/** Codeman's reusable workflows from the working tree, by path. */
export function codemanWorkflows(): Record<string, string> {
  return Object.fromEntries(
    CODEMAN_WORKFLOWS.map((path) => [path, readFileSync(join(ROOT, path), "utf8")]),
  );
}

/** Where each pipeline a repository may start with is, in Codeman's working tree. */
const PIPELINE_FILES: Record<Pipeline, string> = {
  classic: "src/testing/classic-codeman-task.yml",
  template: "templates/codeman-task.yml",
};

/**
 * The workflow files a scenario's repository starts with, pinned to Codeman's commit `sha`, by
 * path: the template `codeman.yml`, and its `pipeline` as `codeman-task.yml`. The classic
 * pipeline, the default, has one node per built-in stage, which most scenarios' agents are
 * scripted for (`src/testing/classic-codeman-task.yml`, the template before it ran a dynamic
 * team); `template` is the real `templates/codeman-task.yml`. A scenario pushes another pipeline
 * to change it.
 */
export function installedTemplates(
  sha: string,
  pipeline: Pipeline = "classic",
): Record<string, string> {
  const read = (path: string) =>
    readFileSync(join(ROOT, path), "utf8").replaceAll(COMMIT_PLACEHOLDER, sha);
  return {
    ".github/workflows/codeman.yml": read("templates/codeman.yml"),
    ".github/workflows/codeman-task.yml": read(PIPELINE_FILES[pipeline]),
  };
}
