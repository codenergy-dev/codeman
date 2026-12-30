# The broker

The [broker](../glossary.md#broker) is the only process that opens [the vault](vault.md). This page describes how it starts, its socket and messages, when it locks, and what surrounds it: memory, environment variables and network. What it asks before an operation is in [the operator's security](security.md).

This is the broker of a clone. The app's is the same code, with [another place](mac-app.md#where-things-are) for its socket and [another life](mac-app.md#the-life-of-the-broker).

## Life

```mermaid
stateDiagram-v2
  [*] --> Locked: the first caller starts it
  Locked --> Unlocked: an unlock, with a proof
  Unlocked --> [*]: locks after 15 minutes, on sleep or when asked
  Locked --> [*]: a minute without a connection
```

**Locking ends the process.** Node.js cannot reliably erase what it had in memory ([memory](#memory)), and the end of the process gives that memory back to the system. The next caller starts a new broker, locked.

### Starting

1. The CLI connects to the socket. If a broker answers, it uses that one.
2. Otherwise it starts one, detached, through `/bin/sh`, which sets `ulimit -c 0` and replaces itself with Node.js in [a clean environment](#environment).
3. The broker checks its own environment and [the directories](vault.md#where-it-is), then listens. Any failed check ends it with a reason.
4. The caller waits up to 5 seconds for it to answer.

The app talks to [its child process](mac-app.md#the-apps-child-process) in JSON lines over standard input and output. That child is not the broker: it starts it, and is a caller like the CLI, which connects to the same socket.

### A single instance

- A broker that finds the socket's path taken connects to it. If another broker answers, the new one ends.
- If nobody answers within 2 seconds, the socket was left by a crash. The broker renames it, deletes it and listens.
- What a crash left in `run/` under a temporary name is deleted after an hour. A newer one may be of a broker that is still starting.
- Two brokers that start together may both do that. So every 5 seconds, and before each operation, a broker checks that the path still leads to its own socket, by its device and inode. If not, it locks.
- Two brokers never overwrite each other's file: a write [checks the generation](vault.md#writing) first.

## The socket

A Unix socket, at `run/broker.sock` in the vault's directory. Nothing listens on the network, except [on the loopback, while the person signs in to GitHub](credentials.md#the-loopback-ports).

- The directory `run/` is `0700`, and is checked as [the vault's directory](vault.md#where-it-is) is. The socket is made under another name in `run/`, gets mode `0600`, since Node.js creates it with more, and only then is linked to its path. A link fails when the path is taken, so two brokers cannot both take it.
- Node.js does not tell who connects to a socket. So the directory is what keeps other users out, and nothing tells one program of the user from another.
- A path over 103 bytes on macOS, or 107 on Linux, is refused with a message, since [the system refuses it](../web/nodejs/node-doc-api-net-md-at-ce7aaf1.md).

### Messages

One JSON object per line, in UTF-8, each way. Every message has the protocol's version, `v`, and the caller's `id`, which the answer repeats: 1 to 64 letters, digits, `-` or `_`. The `id` of an answer is `null` when the broker could not read the caller's.

| From the caller | Fields |
| --- | --- |
| An operation | `v`, `id`, `op`, `args` |
| A confirmation | `v`, `id`, `confirm` (the request's number), `method`, `proof` |
| An unlock | The same, with `key`: the [wrap key](vault.md#keys) |

| From the broker | Fields |
| --- | --- |
| An answer | `v`, `id`, `result` |
| A request for a proof | `v`, `id`, `request`: [the exact bytes the proof covers](security.md#the-request), in base64url |
| An error | `v`, `id`, `error`, with a `code` and a `message` |

To make its keys, an interface needs the vault's ID, the salt and Argon2id's parameters. [`status`](#what-status-gives) gives them, even while the vault is locked, since [the file shows them](vault.md#what-is-in-the-clear) anyway. The interface checks Argon2id's [bounds](vault.md#guessing-the-password) before it spends any memory.

The request is in base64url so that no reader of the message can change a byte of it. The interface decodes it, and does everything from the result.

The codes are `bad-message`, `unknown-operation`, `bad-arguments`, `locked`, `not-confirmed`, `expired`, `slow-down`, `busy`, `changed` and `failed`. `expired` is also the answer to a request that was spent, dropped or never made. No message repeats what the caller sent.

### What `status` gives

It works while the vault is locked, and holds no secret:

| Field | When | What it is |
| --- | --- | --- |
| `state` | Always | `missing`, `locked`, `unlocked` or `unusable` |
| `vault`, `kdf` | The file can be read | What an interface needs to make its keys, as above |
| `locks-at` | `unlocked` | When the vault locks if nobody confirms anything else, in ISO 8601, never later than it does |
| `wait` | After [too many wrong proofs](#wrong-proofs) | The seconds in which no proof is looked at |
| `problem`, `code` | `unusable` | Why, as a text for a person, and as a code |

`code` is `unsafe-place`, `unreadable`, `newer`, `write-failed` or `unsupported`. A broker that cannot start ends with the same codes, or none, in one line of JSON on its standard error.

### Limits

| Limit | Value |
| --- | --- |
| A line from a caller | 64 KiB |
| An answer | 1 MiB |
| A request for a proof | 16 KiB, before base64url |
| Connections at once | 32 |
| Messages without an answer on a connection | 16. The next ones get `busy` |
| Requests waiting for a proof | 1 for each connection. An operation that needs another gets `busy` |
| A line that does not end | The connection is closed after 10 seconds |
| A connection with nothing pending | Closed after a minute |

### Malformed input

- A line that is too long, is not valid UTF-8, or is not one JSON object gets `bad-message`, and the connection is closed.
- A message with an unknown version, a missing or unknown field, or a field of the wrong type gets `bad-message`. The connection stays open.
- The broker reads only the fields it declares, and never copies a caller's keys into an object of its own.
- When a key appears twice, `JSON.parse` keeps the last. The broker writes the request from its own reading, so what the person sees is still what runs.
- No input ends the broker. An unexpected error answers `failed`, and is logged by its code only.

## Locking

The vault locks when the first of these happens:

- **15 minutes without use**, where only an accepted proof counts as use, the unlock's included;
- **the computer sleeps**;
- **a caller asks**, with `vault.lock`;
- **the Mac app ends**, for [the broker of the app](mac-app.md#the-life-of-the-broker);
- **something is wrong**: the socket or the file is no longer the broker's own.

### Why safe reads do not count

The broker cannot tell the person's reads from an agent's. If a safe read counted, an agent that asks every minute would keep the vault open for days. A proof is the only sign that the person is there.

So a person who only looks at the app sees it lock 15 minutes after the last confirmation. The app keeps what it already showed, says when it was read, and asks for Touch ID to refresh it.

### Sleep

Node.js gets no notice of sleep. The broker finds out in two ways:

- **On the Mac, with the app open.** The app gets [notice before the sleep](../web/apple/willsleepnotification.md), which it may delay for up to 30 seconds. It asks the broker to lock, and lets the Mac sleep.
- **Without the app, and on Linux.** The broker keeps a beat every 5 seconds. When it wakes and more than 30 seconds passed since the last beat, by either of its two clocks, it locks before answering anything.

> [!NOTE]
> In the second way, the data key stays in memory while the computer sleeps, and may be written to disk by hibernation. Lock the vault yourself, or encrypt the disk, if that matters to you.

### When it locks

1. The broker refuses new operations, and drops the requests waiting for a proof.
2. It cancels its calls to services. A renewal of the GitHub sign-in, or a write of the vault's file, gets up to 10 seconds to end, since cutting it would lose the sign-in.
3. It answers `locked` to the operations it cancelled, closes the socket and ends.

A broker that is locked already ends in the same way, so `vault.lock` always ends the process. The log has the reason: `idle`, `sleep`, `asked`, `reset`, `socket`, `file`, `signal` when the system ends the process, `unused` after a minute without a connection, or `app` when the Mac app ends. A clone's broker never gives `app`, nor the app's `unused`.

## Wrong proofs

- Up to 4 wrong passwords or proofs in a row cost nothing. From the fifth, the broker refuses every attempt for 1 second, then 2, 4 and so on, up to 60 seconds. It answers `slow-down`, with the time left.
- The count is the broker's, not the connection's, so opening another connection does not help. An accepted proof ends it.
- Each wrong proof is [logged](results.md#the-log).

This slows down guessing through the broker, and shows it. It is not what makes guessing hard: a program of the user can end the broker, which forgets the count, or [guess from the file](vault.md#guessing-the-password) without it. The same program can also use up the attempts, so that the person has to wait.

## Memory

While unlocked, the broker holds the data key, the credentials and the services' short-lived tokens. What Node.js allows is limited:

- **What is done.** The data key and the proof keys are `KeyObject`s, which keep them out of JavaScript's memory and print nothing. Other secrets are buffers, filled with zeros after use, and the process ends at each lock.
- **What cannot be done.** A string cannot be erased, and an `Authorization` header is one. The garbage collector may leave copies. Node.js cannot keep memory out of the swap file. So a secret may stay in memory until the process ends.
- **Another program reading it.** On Linux, it depends on the system's settings for debuggers. On the Mac, it depends on how Node.js is signed.

> [!WARNING]
> The official Node.js for macOS is signed with `get-task-allow`, and with entitlements that let environment variables and unsigned libraries load code into it ([entitlements](../web/nodejs/node-tools-osx-entitlements-plist-at-ce7aaf1.md)). So a debugger of the same user can read a broker started from a checkout. The Node.js inside the app is signed again without them.

What it keeps, and why, is in [the entitlements of the app](mac-app.md#the-entitlements). `NODE_OPTIONS` still loads code into that Node.js, so [the clean environment](#environment) and the absence of a keychain entitlement protect it too.

### Files that would hold memory

- **Core dumps.** The broker starts with `ulimit -c 0`. On Linux, [a system that pipes core dumps to a program](../web/linux-man-pages/core-5-linux-manual-page.md) ignores that limit. `status` says when the system is one of these.
- **The Mac's crash reports.** `ulimit -c 0` does not stop them. When a process crashes, macOS writes one in the user's directory, with the processor's registers and the calls in progress, but not the memory. The broker cannot turn it off.
- **Reports, heap snapshots and profiles.** Node.js writes them only when an option asks for it. The broker starts with none, and refuses to run with one.
- **Uncaught errors.** The broker logs the error's code and ends, without its message or its stack.

## The inspector

A program that opens Node.js's inspector in the broker reads everything in it:

- The broker starts with `--disable-sigusr1`. Without it, [a signal](../web/nodejs/node-doc-api-cli-md-at-ce7aaf1.md) from any program of the user opens the inspector.
- It starts with `--permission`, which keeps the process from opening its own inspector, and gives back only what it needs: reading its code, which includes the files it shares with Codeman's jobs, and reading and writing its directory. It cannot start a program, a worker or a native addon.
- Node.js calls that model a [seat belt](../web/nodejs/node-doc-api-permissions-md-at-ce7aaf1.md). It limits mistakes in the broker's own code, not malicious code.

## Environment

Node.js obeys environment variables that load other code, trust other certificates or send traffic elsewhere. An editor or a shell may have set them without any bad intent.

| Variables | What they could do |
| --- | --- |
| `NODE_OPTIONS`, `NODE_PATH`, `NODE_V8_COVERAGE`, `NODE_COMPILE_CACHE` | Load code into the process, open the inspector, or write files from it |
| `DYLD_*`, `LD_*` | Load a library into the process |
| `NODE_TLS_REJECT_UNAUTHORIZED` | Accept any certificate |
| `NODE_EXTRA_CA_CERTS`, `NODE_USE_SYSTEM_CA`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `OPENSSL_CONF` | Trust another certificate, or change the TLS library |
| `NODE_USE_ENV_PROXY`, `HTTP_PROXY`, `HTTPS_PROXY` | Send requests through a proxy |

- **The broker** starts with an empty environment, and its options on the command line. It checks both as it starts, and ends if it finds a variable of this table, any `NODE_*` or `OPENSSL_*`, a proxy's in lower case, or an option it does not expect.
- **The CLI** starts through a launcher of its own, a short shell script that keeps only `TERM`, `LANG`, `LC_*` and [`NO_COLOR`](cli.md#json). It also sets `ulimit -c 0` and `--disable-sigusr1`, as for the broker, since the CLI holds the password for a moment. If the CLI finds one of these variables, it does not ask for a password, and says which one.
- **The app** starts its child process with an empty environment. Its CLI has [a signed program](mac-app.md#the-cli-of-the-app) in place of the launcher.

This guards against settings left in a shell. A program of the user can still change the launcher ([what is not covered](security.md#what-is-not-covered)).

## Network

- **Certificates.** The broker trusts only the list of certificate authorities inside Node.js, which it sets itself with [`tls.setDefaultCACertificates`](../web/nodejs/node-doc-api-tls-md-at-955266b.md). So it does not work on a network that decrypts HTTPS to inspect it, nor behind a mandatory proxy.
- **Hosts.** Each service has a list of hosts in the code. The broker sends a credential only to the hosts of its own service, over HTTPS. It also refuses to send anything that holds a credential of another service.
- **Methods.** Everything is a `GET`, except a short list of addresses of GitHub and Google Cloud. They give or revoke tokens, except one, a read that Google serves only as a `POST`: [the project's policy](../web/google-cloud/method-projects-getiampolicy.md).
- **Redirects** are refused: an answer that sends the broker to another address is a failure.
- **Limits.** A service has 8 seconds to answer, and at most 1 MiB. The broker calls Salad at most 20 times a minute, and each other service at most 60. Past that, the operation gets `busy`. An operation of several calls asks for room for them all before the first.
- **A pause that a service asks for** fails the call, and the broker does not try it again. GitHub [asks for one](../web/github/rate-limits-for-the-rest-api.md) with a `403` or a `429`, which the broker tells apart from a refused credential.
- **Errors** are in the broker's own words. What a service said is never repeated.
- **Repeated reads.** The same safe read of a service, asked again within 30 seconds, gets the earlier answer, unless the vault changed. Without this and the limits, an agent could spend a rate limit that [Codeman's jobs may share](credentials.md#sharing-the-jobs-user).
