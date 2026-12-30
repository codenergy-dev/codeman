# The Mac app

The [Mac app](../glossary.md#mac-app) will be the [operator](../glossary.md#operator) in a window, from the Mac App Store. The store requires the [App Sandbox](../web/apple/app-sandbox.md), so where things are, how the CLI works and how the broker ends differ from a clone. This page is the design of those differences.

> [!IMPORTANT]
> **None of this is built.** The maintainer approved it on 2026-12-30 ([decision 19](../plans/2026-12-29-operate-codeman-from-an-app-and-a-cli.md#19-the-design-of-the-sandboxed-app)), and the plan's [step 7](../plans/2026-12-29-operate-codeman-from-an-app-and-a-cli.md#7-build-the-app) builds it. What it relies on and nobody has proven yet is in [the trials](mac-app-trials.md).

[The operator's security](security.md) and the pages beside it hold for the app too, except for this:

| | From a clone | In the app |
| --- | --- | --- |
| Who asks for the password | The CLI, in the terminal | The app, in its window, or Touch ID |
| What the CLI does | Everything | Reads, and locks the vault |
| The vault and the log | [The user's directory](vault.md#where-it-is) | The app's container |
| The socket | Beside the vault | The container of an app group |
| Who starts the broker | The first caller | Only the app, and it ends with the app |

## Who can make the app ask

Only the person, by pressing a button in the app's window. No request goes from the CLI, or from any other program, to the app.

A sandboxed program cannot turn off the terminal's echo, so the app's CLI cannot ask for a password. A window that opened on its request would let any agent show a real password prompt at will, and teach people to trust windows that appear. So the CLI only watches whether the vault is open:

1. `codeman doctor` finds the vault locked. At a terminal, it says to unlock Codeman in its app, and waits for up to 2 minutes. Without a terminal, or with `--json`, it fails at once with `needs-person`.
2. The person goes to the app and presses **Unlock**. Only then does the app show what an unlock allows, and take Touch ID or the password.
3. The CLI sees the open vault, and goes on.

> [!WARNING]
> Codeman never asks on its own. A Codeman window that asks for your password without you having pressed a button in the app is false.

| An agent may | What happens |
| --- | --- |
| Open the app, or bring it to the front | The app shows a button, and no prompt |
| Look for another way to a prompt, such as a link or a script | The app declares no URL scheme, document type, service or scripting |
| Ask the broker for a proof | It gets the request on [its own connection](security.md#rules), and the app does not show it |
| Tell the person to unlock Codeman, or draw a false window | [Nothing prevents it](security.md#what-is-not-covered). While the vault is open, the app shows until when, with a button to lock it |

The app has a CLI screen of its own, which runs all of Codeman's commands. What the person types there is confirmed in the app.

## Where things are

| What | Where |
| --- | --- |
| `vault.json` and `log/` | `~/Library/Containers/<the app's ID>/Data/Library/Application Support/Codeman/` |
| `run/broker.sock` | `~/Library/Group Containers/<team's ID>.codeman/run/` |

- **Apart,** so that the sandbox of the CLI reaches the broker, and neither the vault's file nor the log.
- **The group's name** starts with the identifier of the team that signs the app. Such a group [needs no registration, and gives no access to the keychain](../web/apple/accessing-app-group-containers-in-your-existing-macos-app.md).
- **At the root of the group's container,** since [a socket's path](broker.md#the-socket) has at most 103 bytes. This leaves 36 for the user's short name. A longer name is refused with a message.
- **The path of the group** has to come from [the system's method](../web/apple/macos-sequoia-15-release-notes.md). The app and the CLI's entry call it, and start nothing when it differs from the path the core computes from the list of users. So no variable or argument leads elsewhere, as in a clone.
- **After the app is deleted,** macOS keeps both containers. The person deletes them in the Finder.

### The containers' protection is not counted on

Apple says that macOS asks the person before another program opens [an app's container](../web/apple/accessing-files-from-the-macos-app-sandbox.md), since macOS 14, or [a group's](../web/apple/macos-sequoia-15-release-notes.md), since macOS 15. The app requires macOS 14 or later, so its vault is always in a place of that kind. But the design claims nothing from it:

- One "yes" opens every app's container to that program until it exits. For an agent, that program is probably its terminal.
- It is not expected to stop an administrator, a program with Full Disk Access, or who reads a backup.
- In a trial, a program outside the sandbox read a file in an app's container and connected to a socket there, without any question. The app was signed by nobody, so this shows neither that the protection works nor that it fails.

What protects the vault is [its encryption](vault.md#encryption) and [the proofs](security.md#proofs), as in a clone.

## The app and a clone on one Mac

They are two vaults that never meet, each with its broker:

- The CLI of a clone knows only the clone's place, and the CLI of the app only the group's socket. `status` says which vault it speaks of.
- Both use the same [loopback ports](credentials.md#the-loopback-ports). The second sign-in at a time takes the next free one.
- Each broker counts [its calls](broker.md#network) alone, so the two together may send Salad 40 requests a minute.

### Importing the vault of a clone

`vault.import` will be a [write](security.md#classes), allowed only while the app has no vault:

1. The person chooses `vault.json` in [the system's panel](../web/apple/nsopenpanel.md), which lets the app read it. The app copies it into its own directory.
2. The broker [checks the copy](vault.md#the-file) as any vault. The person gives that vault's password, as for an unlock.
3. The broker writes a new vault with the same credentials, and a new ID, salt and data key. Touch ID is not carried over. The copy is deleted.
4. The app says where the old file is, that it still opens with its password, and how to delete it. The app never changes it.

> [!WARNING]
> An import is a move. Both files hold the same credentials, so use only the new vault, and delete the old file. Do not disconnect its services or revoke anything: that would end the app's access too. Even without that, [the first renewal](credentials.md#staying-signed-in) of the GitHub sign-in in one vault ends it in the other.

To use both the app and a clone, do not import: connect the services in each.

## The CLI of the app

The app installs nothing outside itself, as [the store requires](../web/apple/app-review-guidelines.md). Its CLI screen shows a line for the person to run:

```sh
ln -s /Applications/Codeman.app/Contents/MacOS/codeman-cli ~/.local/bin/codeman
```

On a Mac that also has a clone, it suggests another name for the link, `codeman-app`.

| Command | In the app's CLI |
| --- | --- |
| `status`, `doctor`, `connect --check`, `log`, `vault lock` | Work while the app is open |
| `help` | Always works |
| The others, which create, open or change the vault or connect a service | Fail with `needs-person`, and name the screen of the app that does it |

**The entry.** `codeman-cli` is a small signed program that replaces itself with the app's Node.js:

- It does the work of [the clone's launcher](broker.md#environment): no core dumps, and the same clean environment. It also fixes the script and the options of Node.js, so its caller chooses neither. A shell script could not do this, because the app's Node.js [does not start outside a sandbox](#what-the-entitlements-rely-on).
- It is in `Contents/MacOS`. From `Contents/Helpers`, its sandbox reached neither the app's Node.js nor its resources.
- Its name is not `codeman`, which most Macs take for the same name as the app's own `Codeman`.
- It has an identifier of its own, in an `Info.plist` inside the file.

## The life of the broker

Nothing may [keep running after the person quits](../web/apple/app-review-guidelines.md) the app. So its broker is not detached, as [a clone's](broker.md#starting) is:

- **Starting.** The app starts its Node.js child, and the child starts the broker with a pipe as its standard input. The app's CLI never starts one.
- **The app ends,** also by a crash or by force. The pipe closes, and the broker [locks and ends](broker.md#when-it-locks), with the reason `app` in the log.
- **The person quits.** The app asks for the lock first, and [delays its own end](../web/apple/applicationshouldterminate.md) until the broker is gone. Closing the last window quits the app, so no vault stays open without a window.
- **The vault locks for another reason.** The child starts a new broker, locked. So a caller can tell "locked" from "the app is closed".
- **The app is closed.** The CLI fails with `needs-person`, and says to open the app. It does not open it, so that an agent cannot bring it up through Codeman.

## The entitlements

The app has three programs, all signed with the [hardened runtime](../web/apple/hardened-runtime.md). Each has only these entitlements:

| Entitlement | App | Its Node.js | The CLI's entry | For |
| --- | --- | --- | --- | --- |
| `app-sandbox` | Yes | Yes | Yes | The store's rule |
| `inherit` | No | Yes | No | Taking the sandbox of the program that starts it |
| `application-groups` | Yes | No | Yes | The socket |
| `network.client` | Yes | No | No | The services, which the broker calls with the app's sandbox |
| `network.server` | Yes | No | No | The return of the GitHub sign-in |
| `files.user-selected.read-only` | Yes | No | No | The import |
| `keychain-access-groups` | Yes | **No** | **No** | The [Touch ID key](security.md#from-touch-id) |
| `cs.allow-unsigned-executable-memory` | No | On Intel | No | Compiling just in time |
| `cs.allow-jit` | No | On Apple silicon | No | [The same](../web/apple/allow-execution-of-jit-compiled-code-entitlement.md) |

Each name starts with `com.apple.security.`, except `keychain-access-groups`.

### What the entitlements rely on

Tried on 2026-12-30 on an Intel Mac with macOS 15.8, Node.js 24.21.0 and an app signed by nobody:

| Node.js signed with `app-sandbox`, `inherit` and | Result |
| --- | --- |
| Nothing else, without the hardened runtime | Works |
| The hardened runtime | Crashes at the start |
| The hardened runtime and `cs.allow-jit` | Crashes at the start |
| The hardened runtime and `cs.allow-unsigned-executable-memory` | Starts |
| The hardened runtime and both | Works: Argon2id, a Unix socket, HTTPS and the loopback |

- **Outside a sandbox,** this Node.js ends as it starts. So another program cannot run a script of its own with it from a shell.
- **The network** comes from the program that starts it. Under the CLI's entry, the same Node.js had none.
- **The hardened runtime is needed.** Without it, a library named in `DYLD_INSERT_LIBRARIES` was loaded into the entry. With it, the library was not.
- **Apple's page** says that a tool with more than `app-sandbox` and `inherit` [may crash](../web/apple/embedding-a-command-line-tool-in-a-sandboxed-app.md). So this is tried again with each new version of macOS or Node.js.
- **If Apple refuses it,** Node.js can go without the hardened runtime and the two `cs.` entitlements. That gives up the runtime's protection of its memory, so it is asked for first.
