/**
 * What differs between the CLI of a clone and the one of the Mac app. The first asks for the
 * password in the terminal. The second asks for nothing: the person acts in the app's window.
 * See docs/operator/mac-app.md#who-can-make-the-app-ask.
 */
export interface Home {
  readonly name: "clone" | "app";
  /** Whose vault it is, for `status`: the other home may have one of its own. */
  readonly owner: string;
  /** What the person does next, for each state of the vault. */
  readonly create: string;
  readonly unlock: string;
  readonly unlocked: string;
  readonly reset: string;
  /** The rule about passwords, for `help`. */
  readonly rule: string;
}

export const CLONE: Home = {
  name: "clone",
  owner: "this clone of Codeman",
  create: "Create it with: codeman vault create",
  unlock: "Unlock it with: codeman vault unlock",
  unlocked: "See your services with: codeman connect --check",
  reset: "If the file is damaged, move it aside with: codeman vault reset",
  rule: "Codeman asks for passwords and keys only in the terminal, when it needs them. Never give one in the command line. Type the vault's password only for a command that you typed yourself.",
};

export const APP: Home = {
  name: "app",
  owner: "the Codeman app",
  create: "Create it in the Codeman app, on its Vault screen.",
  unlock: "Unlock it in the Codeman app, with its Unlock button.",
  unlocked: "See your services with: codeman connect --check",
  reset: "If the file is damaged, move it aside in the Codeman app, on its Vault screen.",
  rule: "This command never asks for a password or a key. The Codeman app asks for the vault's password only after you press a button in its window: a window that asks without it is false.",
};
