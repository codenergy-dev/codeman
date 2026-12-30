# The CLI

`codeman` is the [operator](../glossary.md#operator) in a terminal, on macOS and Linux. It is a caller of [the broker](broker.md) like any other: it holds no credential, and asks you for the vault's password when an operation needs [a proof](security.md#proofs).

This page is about the CLI of a clone. The Mac app has [a CLI of its own](mac-app.md#the-cli-of-the-app), which only reads and locks the vault.

## Start it

1. Have Node.js 24.7 or later in your `PATH`. The CLI runs from a clone of this repository, without `npm ci` or a build.
2. In the clone, run `src/operator/cli/codeman help`.
3. To call it from anywhere, link it into a directory of your `PATH`:

   ```sh
   ln -s "$PWD/src/operator/cli/codeman" ~/.local/bin/codeman
   ```

> [!IMPORTANT]
> Always start it through that file, and not with `node`. It is the launcher that leaves [your shell's settings](broker.md#environment) out of a program that reads a password.

## Commands

| Command | What it does | Needs |
| --- | --- | --- |
| `status` | Says whether the vault exists, and whether it is locked | Nothing |
| `doctor` | Checks how Codeman is set up, and says how to fix what is wrong ([doctor](doctor.md)) | An unlocked vault |
| `doctor --organization <name>`, `doctor --repository <organization>/<name>` | Checks only that part | An unlocked vault |
| `connect --check` | Says how each service is, or one: `connect <service> --check` | An unlocked vault |
| `connect <service>` | Connects a service | The password |
| `connect <service> --replace` | Changes what is connected | The password |
| `connect <service> --disconnect` | Forgets it, and says what to revoke | The password |
| `vault create` | Makes the vault, with a password you choose | A terminal |
| `vault unlock`, `vault lock` | Opens it, or closes it | The password to open, nothing to close |
| `vault change-password` | Gives it another password | The password |
| `vault reset` | Moves it aside, when you forgot the password | A word typed in the terminal |
| `log` | Shows what the broker did, the last 20 lines or `--lines <number>` | Nothing |
| `help` | Lists the commands, or explains one: `help <command>` | Nothing |

- A command that needs an unlocked vault asks to unlock it first. The unlock and the operation then ask for the password [once each](security.md#from-the-password).
- Touch ID belongs to the Mac app, so no command adds or removes it.

### Connecting each service

What each one stores, and how to revoke it, is in [the operator's credentials](credentials.md#connecting).

| Service | Commands |
| --- | --- |
| GitHub | 1. `connect github --owner <organization>` registers the operator App, once. Add `--kind user` when a user owns it, and `--pool` when several organizations share it<br>2. Install the App on each organization, in the browser: GitHub takes one at a time, and `connect github --check` shows the address to open again<br>3. `connect github` signs in |
| GitHub, with the App of another computer | `connect github --client-id <ID>` signs in with a code |
| Google Cloud | 1. `connect google --project <ID>` says what [the setup script](credentials.md#the-setup-script) does and where to read it, and gives the command that runs it in Cloud Shell. It then waits for the number that the script prints<br>2. To finish later: `connect google --project-number <number>`<br>3. To change the key, add `--replace` to both. The script then waits in Cloud Shell, and removes the earlier key once you answer `y` there |
| OpenRouter, Runpod | `connect openrouter` or `connect runpod` asks for the key |
| Salad | `connect salad --organization <name>` asks for the key |

- **Google's earlier keys.** After `connect google --replace` finished, and after `connect google --disconnect`, the CLI shows the command that [removes the key](credentials.md#removing-a-key) that the vault gave up, and where to read its script. `doctor` shows it again while Google accepts that key.
- **The browser.** The CLI shows the address, and accepts only GitHub's or the broker's own page. On a Mac it also opens it, with `/usr/bin/open` and no shell. On Linux you open it: `xdg-open` is a shell script that needs variables the launcher leaves out.
- **Stopping the wait.** Ctrl+C ends the CLI's waiting, and not the sign-in. `connect github --check` says how it went.

## Passwords and keys

They are typed in the terminal, by [these rules](security.md#asking-for-the-password-in-a-terminal). No option, argument, variable or file takes one.

- The CLI refuses what it does not know in a command line without repeating it, since it may be a password. An argument that looks like a credential is refused too.
- If you did put one there, change it at its service: your shell may have kept it in its history.

## JSON

Every command takes `--json`. The answer is one line on the standard output, such as these, cut short:

```json
{"version":2,"command":"status","result":{"state":"locked", …}}
{"version":2,"command":"connect","error":{"code":"needs-person","message":"…"}}
```

- **`version`** goes up when a field goes away or changes its meaning, and not when one is added. In version 2, `connect google --project` gives `command` and `source` in place of `script`, and `docs` in `doctor` is an address.
- **`command`** is `null` when the command line was refused.
- **`result`** is what the operation returned, with the mark of [untrusted text](results.md#untrusted-text). Control characters and those nobody sees are escaped.
- **`status`** gives `home`, whose vault it is: `clone`, or `app` for the CLI of the Mac app. The rest is [what the broker gives](broker.md#what-status-gives).
- **`doctor`** gives `counts`, `findings`, which are not of one organization, and `organizations`, each with its own findings and those of its `repositories`. A finding has a `check` and a `status`, which is `good`, `problem`, `warning` or `cannot-tell`. It also has a `code`, a `title`, a `text`, and `causes` and `docs`, the address of the page that fixes it, when it is not good. The names between braces in `text` are fields beside it, so that text of a service keeps its mark. A fix that is a command to paste comes as `command`, with the `source` where its script is read.
- **`advice`** in `connect` is a list of what is left to do, each with a `code` and a `text`, and with a `command` and a `source` when there is one to paste.
- **`error.code`** is one of the CLI's own, `usage`, `needs-person`, `unsafe-environment`, `cancelled` or `failed`, or [one of the broker's](broker.md#messages) or the vault's.
- **What a person must answer** is still asked in the terminal, never on the standard output. `connect google --project <ID>` ends once it gave the `command` for Cloud Shell and the `source` to read.

Without `--json`, the result goes to the standard output and an error to the standard error. The text is for people, and may change at any time. Its colors only repeat what the words say, and appear only on a terminal, without [`NO_COLOR`](../web/no-color/no-color-disabling-ansi-color-output-by-default.md).

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Done. `connect --check` also gives 0 when a service is not connected: read its `state` |
| 1 | It failed, and the message says why |
| 2 | The command line is wrong, or has something that the command does not take |
| 3 | It needs a person at a terminal |
| 4 | `doctor` did its work, and found a problem. Warnings and checks without an answer alone give 0: read `counts` |
| 130 | Cancelled, by Ctrl+C or by an answer |

A signal that ends the CLI, such as SIGTERM, gives the shell's usual code for it.

## Adding a command

1. Write it in a file of its own in `src/operator/cli/`, as a `Command` of `command.ts`.
2. Name it in `commands.ts`. `help`, `--json` and the refusal of unknown arguments come with it.
3. If it uses an operation that needs a proof, add [its sentence](security.md#the-sentences-and-the-examples).
