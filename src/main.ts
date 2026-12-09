import { actionCommit, templateVersionProblem } from "./action.ts";
import { E2E } from "./e2e.ts";
import {
  inferenceProvider,
  kindSources,
  providerAccounts,
  toolPodInference,
} from "./inference/index.ts";
import type { InferenceProvider } from "./inference/provider.ts";
import { Ledger } from "./ledger.ts";
import { GitHubAttachments, renderedHtml } from "./platform/github/attachments.ts";
import { GitHubActionsResults } from "./platform/github/ci.ts";
import { GITHUB } from "./platform/github/conventions.ts";
import { GitHubPlatform, octokit } from "./platform/github/platform.ts";
import type { Runtime } from "./runtime/runtime.ts";
import type { Services } from "./services.ts";
import { agent } from "./steps/agent.ts";
import { apply, teamApply } from "./steps/apply.ts";
import { check, checkStart, checkStop } from "./steps/check.ts";
import { closeKey, openKey, release } from "./steps/keys.ts";
import { checkRunner } from "./steps/runner.ts";
import { select } from "./steps/select.ts";
import { start } from "./steps/start.ts";
import { teamCloseKey, teamOpenKey, teamRelease, teamStart } from "./steps/team.ts";
import { teamAgent } from "./steps/team-agent.ts";
import { backendStore } from "./store/backend.ts";
import type { Store } from "./store/store.ts";

/** Each job of the Codeman workflow runs one step. See docs/runs/runs-and-jobs.md#jobs. */
const STEPS: Record<string, (services: Services) => Promise<void>> = {
  select,
  start,
  "open-key": openKey,
  agent,
  apply,
  "close-key": closeKey,
  "release-pod": release,
  "check-runner": checkRunner,
  "check-start": checkStart,
  check,
  "check-stop": checkStop,
  "team-start": teamStart,
  "team-open-key": teamOpenKey,
  "team-agent": teamAgent,
  "team-close-key": teamCloseKey,
  "team-apply": teamApply,
  "team-release": teamRelease,
};

/**
 * Codeman on GitHub: the App's tokens for the platform, the job's token for CI results, the
 * inference provider with the key jobs' credentials, and the store with the job's OIDC token.
 */
export function gitHubServices(runtime: Runtime, shared?: { store: () => Store }): Services {
  const client = (input: string) => octokit(runtime.input(input, { required: true }));
  // One provider per job, which opens or closes its run.
  let provider: InferenceProvider | undefined;
  // One store per job, so its token serves every request.
  let store: Store | undefined;
  const theStore =
    shared?.store ??
    (() => {
      store ??= backendStore(runtime, E2E?.fetch);
      return store;
    });
  const inference = () => {
    provider ??= inferenceProvider(runtime, theStore);
    return provider;
  };
  return {
    runtime,
    conventions: GITHUB,
    commit: actionCommit(),
    platform: (access = "default") =>
      new GitHubPlatform(
        client(access === "workflows" ? "workflow-token" : "github-token"),
        runtime.repository,
        { appSlug: runtime.input("app-slug") || undefined },
      ),
    ci: () => new GitHubActionsResults(client("github-token"), runtime.repository),
    attachments: () =>
      new GitHubAttachments({
        token: runtime.input("github-token", { required: true }),
        html: renderedHtml(client("github-token"), runtime.repository),
      }),
    inference,
    toolInference: (choice) => toolPodInference(runtime, theStore, choice),
    accounts: () => providerAccounts(runtime),
    kindSources,
    store: theStore,
    ledger: (job, pool) => new Ledger(theStore(), { runtime, job, pool }),
    withRuntime: (other) => gitHubServices(other, { store: theStore }),
  };
}

/**
 * Runs the job's step, once the workflow files that call it are the template version this code
 * expects: a step of another version would miss inputs it needs, or read outputs no job gives.
 */
export async function run(services: Services, commit = actionCommit()): Promise<void> {
  const problem = templateVersionProblem(services.runtime.input("template-version"), commit);
  if (problem) throw new Error(problem);
  const name = services.runtime.input("step", { required: true });
  const step = STEPS[name];
  if (!step)
    throw new Error(`Unknown step "${name}". Use one of: ${Object.keys(STEPS).join(", ")}.`);
  await step(services);
}
