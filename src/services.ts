import type { ProviderAccounts } from "./inference/budget.ts";
import type { InferenceChoice, PodChoice } from "./inference/index.ts";
import type { KindSources } from "./inference/kinds.ts";
import type { InferenceProvider } from "./inference/provider.ts";
import type { Ledger } from "./ledger.ts";
import type { Conventions } from "./platform/conventions.ts";
import type { Attachments, CiResults, Platform } from "./platform/platform.ts";
import type { Pool } from "./pool.ts";
import type { Runtime } from "./runtime/runtime.ts";
import type { Store } from "./store/store.ts";

/**
 * What a step works with: the runtime it runs in, the platform it works on, the inference
 * provider its agent runs use, and Codeman's store. `src/main.ts` builds them; tests pass fakes.
 */
export interface Services {
  runtime: Runtime;
  conventions: Conventions;
  /**
   * The commit of Codeman the step runs from, when the action's checkout is one: the commit the
   * pipeline's nodes must pin. Undefined in a local build, and in tests unless one sets it.
   */
  commit: string | undefined;
  /**
   * The platform's API with the step's credentials. `workflows` asks for credentials that may
   * also write CI configuration, which only accepting staged workflows needs.
   */
  platform(access?: "default" | "workflows"): Platform;
  /** The CI's results, with read-only credentials. */
  ci(): CiResults;
  /** Files attached to the conversation, with read-only credentials. */
  attachments(): Attachments;
  /** Where agent runs get their model, with the key jobs' credentials. */
  inference(): InferenceProvider;
  /**
   * Where a run's tool gets its pod outside the agent's instance (`InferenceChoice.tools`), with
   * the key jobs' credentials: a provider of its own for each pod's choice.
   */
  toolInference(choice: PodChoice & InferenceChoice): InferenceProvider;
  /** The providers' accounts that the budgets read, with the key jobs' credentials. */
  accounts(): ProviderAccounts;
  /** Where profiles' kinds are read: public sources, without credentials (`Kinds`). */
  kindSources(): KindSources;
  /**
   * Codeman's store, with the job's identity. Throws, saying what to set, when the backend's
   * settings are missing.
   */
  store(): Store;
  /**
   * The ledger of the step's job, on the store; `job` names the step, and `pool` the pool whose
   * pods and endpoints its runs use (the organization alone when undefined).
   */
  ledger(job: string, pool?: Pool): Ledger;
  /**
   * The same services for another runtime, as a team's steps give each agent its own
   * (`OverlayRuntime`), sharing the store. Without it, only the runtime changes.
   */
  withRuntime?(runtime: Runtime): Services;
}

/** `services` for `runtime`, as `withRuntime` gives them. */
export function servicesFor(services: Services, runtime: Runtime): Services {
  return services.withRuntime ? services.withRuntime(runtime) : { ...services, runtime };
}
