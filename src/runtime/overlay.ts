import type { RepositoryRef } from "../platform/types.ts";
import type { Runtime } from "./runtime.ts";

/**
 * A step's runtime for one agent of a team (docs/tasks/teams.md): the job's own, with some inputs
 * set for that agent, its outputs kept apart, and its logs named after it. The team's steps run a
 * single agent's step once per agent through it, and give the outputs on as one map.
 */
export class OverlayRuntime implements Runtime {
  readonly #base: Runtime;
  readonly #inputs: Readonly<Record<string, string>>;
  readonly #prefix: string;
  readonly outputs = new Map<string, string>();
  failed: string | undefined;

  constructor(base: Runtime, inputs: Readonly<Record<string, string>>, name: string) {
    this.#base = base;
    this.#inputs = inputs;
    this.#prefix = `[${name}] `;
  }

  input(name: string, options?: { required?: boolean }): string {
    const value = this.#inputs[name];
    if (value === undefined) return this.#base.input(name, options);
    if (options?.required && value === "")
      throw new Error(`Input required and not supplied: ${name}`);
    return value;
  }

  output(name: string, value: string): void {
    this.outputs.set(name, value);
  }

  info(message: string): void {
    this.#base.info(`${this.#prefix}${message}`);
  }

  warning(message: string): void {
    this.#base.warning(`${this.#prefix}${message}`);
  }

  error(message: string): void {
    this.#base.error(`${this.#prefix}${message}`);
  }

  startGroup(name: string): void {
    this.#base.startGroup(`${this.#prefix}${name}`);
  }

  endGroup(): void {
    this.#base.endGroup();
  }

  summary(heading: string, text: string, items: readonly string[]): Promise<void> {
    return this.#base.summary(heading, text, items);
  }

  mask(secret: string): void {
    this.#base.mask(secret);
  }

  idToken(audience: string): Promise<string> {
    return this.#base.idToken(audience);
  }

  /** Kept, not passed on: one agent's failure is not the team's step's. */
  fail(message: string): void {
    this.failed = message;
    this.#base.warning(`${this.#prefix}${message}`);
  }

  workspace(): string {
    return this.#base.workspace();
  }

  get tempDir(): string {
    return this.#base.tempDir;
  }

  get run(): { id: string; attempt: number; url: string } {
    return this.#base.run;
  }

  runIdOf(url: string): string | undefined {
    return this.#base.runIdOf(url);
  }

  get repository(): RepositoryRef {
    return this.#base.repository;
  }
}
