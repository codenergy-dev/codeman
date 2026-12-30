# Trials of the Mac app

What [the design of the Mac app](mac-app.md) relies on, and nobody has proven yet. Each trial uses a false vault and services on the same computer, never real credentials. When one is done, its result goes to the page that relies on it, and its line leaves this page.

## On any Mac

| Trial | Passes when |
| --- | --- |
| The app, its child and the broker, ended by Quit, by a crash and by `kill -9` | [B-17](requirements.md#the-broker) holds, and a write under way leaves a whole file |
| The CLI's entry with an identifier of its own | It gets a container that is not the app's |
| The app opens an address in the browser | The browser opens it, and the loopback gets the return |
| The app imports a file through the system's panel | It reads the chosen file, and not another in the same directory |

On 2026-12-30, the broker's part of the first one passed: tied to its parent by a pipe, it ended when the parent was killed. Started as a clone's, it went on running.

> [!NOTE]
> Each identifier leaves a directory in `~/Library/Containers`, which macOS lets only the Finder delete.

## With the maintainer's Apple account

Each needs the maintainer's authorization first.

| Trial | Passes when |
| --- | --- |
| The app and the CLI's entry, signed by the team, share the group's container | The CLI reaches the broker without any question from the system, and without a network entitlement |
| Another program opens the vault's file and connects to the socket, also from a terminal with Full Disk Access | The answers are recorded. [The design does not depend on them](mac-app.md#the-containers-protection-is-not-counted-on) |
| Touch ID in the sandboxed app | [P-11](requirements.md#proofs) holds: neither the CLI's entry, the app's Node.js nor another app of the team reads the key |
| A build sent to App Store Connect | It is accepted with [these entitlements](mac-app.md#the-entitlements) and programs |
| The review of TestFlight | It is accepted |
| The app from TestFlight, on macOS 15 | It is recorded whether the system asks, [by mistake](../web/apple/macos-sequoia-15-release-notes.md), about the container of its own group. If so, the testers are told before |

## On an Apple silicon Mac

| Trial | Passes when |
| --- | --- |
| Node.js with the hardened runtime, `inherit` and `cs.allow-jit` | Argon2id, a Unix socket, HTTPS and the loopback work |
| The same with both `cs.` entitlements | They work too, so that both processors can be signed alike |
| One file for both processors | Each part has its entitlements, and the app's signature is valid |
| That Node.js started from a shell | It ends as it starts |

## Tried without an answer

Whether the hardened runtime keeps other programs from reading the memory of Node.js. A plain program was refused by every Node.js tried, the official one included, so the trial shows no difference. A debugger could, but asks for an administrator's password.
