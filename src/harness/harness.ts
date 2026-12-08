/** A command to run inside the sandbox. Secrets go in `env`, never in `args`, which any user can list. */
export interface HarnessCommand {
  file: string;
  args: string[];
  env: Record<string, string>;
}

export interface HarnessOptions {
  /** Path to the executable returned by `install`. */
  executable: string;
  /** The model's ID: OpenRouter's, such as `deepseek/deepseek-v4.1-flash`, or the engine's. */
  model: string;
  apiKey: string;
  /**
   * An OpenAI-compatible API to use instead of OpenRouter: a gateway of Codeman's self-hosted
   * inference, which takes `apiKey` as its token. `vision` says its model reads images.
   */
  provider?:
    | { baseUrl: string; contextLength?: number | undefined; vision?: boolean | undefined }
    | undefined;
  /** Short instruction for the agent; the full task is in a file it is pointed to. */
  prompt: string;
  /** Absolute path of Codeman's working rules, to load next to the repository's `AGENTS.md`. */
  instructions?: string | undefined;
  /** Sends `prompt` to the session that ran last, instead of starting a new one. */
  resume?: boolean | undefined;
  /**
   * A team's agent (docs/tasks/teams.md): the chat, a local MCP server the harness starts with
   * `command`, whose tools it calls without asking, each for up to `timeoutMs`; and directories
   * outside the working copy it may read, such as the integration branch.
   */
  chat?: { name: string; command: string[]; timeoutMs: number; directories: string[] } | undefined;
}

/** A third-party coding agent that Codeman drives. Codeman owns the sandbox, the task and the output. */
export interface Harness {
  readonly name: string;
  /**
   * Whether `resume` continues the session after its process was stopped, with its history.
   * Codeman then interrupts the agent with a notice, and wraps up in the same session.
   */
  readonly resumes: boolean;
  /** Downloads and verifies the harness into `dir`, and returns the path to its executable. */
  install(dir: string): Promise<string>;
  /** Builds the command that runs one task in the current directory. */
  command(options: HarnessOptions): HarnessCommand;
}
