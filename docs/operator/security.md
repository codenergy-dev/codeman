# The operator's security

The [operator](../glossary.md#operator) is what a person runs on their own computer to see how Codeman is set up: a [broker](../glossary.md#broker), a CLI and a [Mac app](../glossary.md#mac-app). This page says what it protects, from whom, what it does not protect, and what each operation needs before it runs.

> [!NOTE]
> The maintainer approved this design on 2026-12-29, and [what differs in the Mac app](mac-app.md) on 2026-12-30. So far, `src/operator/` has the vault, the broker with the operations on the vault and on the services, the layers that protect what they return, the CLI and `doctor`. **Of the app, [only a part](mac-app.md) exists:** its Vault screen asks for the password and shows confirmations as these pages say. Wherever they speak of its other screens or of Touch ID, they say what it will do. The [plan](../plans/2026-12-29-operate-codeman-from-an-app-and-a-cli.md) says what each step builds.

| Page | Read it to … |
| --- | --- |
| [The CLI](cli.md) | Start it, and know its commands, its JSON and its exit codes |
| [Doctor](doctor.md) | Know what each check of a setup reads, and what none can see |
| [The vault](vault.md) | Know the file that holds the credentials, its encryption and its password |
| [The broker](broker.md) | Know the process that opens the vault, its socket, its messages and when it locks |
| [What operations return](results.md) | Know how an answer is kept free of credentials, and what the log keeps |
| [Credentials](credentials.md) | Know what is stored for each service, its reach if stolen, and how to revoke it |
| [The Mac app](mac-app.md) | Know what differs in the app: who may ask, where the vault is, its CLI and its entitlements |
| [Building the Mac app](mac-app-build.md) | Build it from a clone, see its screens, test it, and change its Node.js or its icons |
| [Trials of the Mac app](mac-app-trials.md) | Know what its design relies on that is not proven yet |
| [Requirements](requirements.md) | Find the checkable form of these pages, which the tests refer to |

## What is protected

The credentials of the services Codeman relies on: a GitHub sign-in, a private key that Google Cloud accepts, and the keys of OpenRouter, Runpod and Salad. They are in the [vault](../glossary.md#vault), an encrypted file, and only the broker decrypts it.

```mermaid
flowchart LR
  subgraph callers["Callers: never get a credential"]
    app["Mac app"]
    cli["CLI"]
    other["Any other program<br/>of the same user"]
  end
  broker["Broker<br/>classes, proofs, answers, log"]
  vault[("Vault<br/>encrypted file")]
  services["GitHub, Google Cloud,<br/>OpenRouter, Runpod, Salad"]
  app --> broker
  cli --> broker
  other --> broker
  broker --- vault
  broker --> services
```

The broker cannot tell who calls it. The person's terminal, an agent's shell and a script of the same user all look the same to it. So it trusts no caller, and decides only from what is asked and from a [proof](../glossary.md#proof).

## From whom

| Threat | Covered | How |
| --- | --- | --- |
| A program that collects known files, such as `~/.config/gh` | Yes, as far as the password is strong | The vault's file is encrypted. A copy of it can be [guessed offline](vault.md#guessing-the-password) |
| An agent or a tool that reads files, environment variables or logs by accident | Yes | No credential is in them, and no operation returns one |
| An agent that calls the broker on purpose, through the CLI or a program of its own | Yes, for anything beyond a safe read | The broker asks for a proof, which needs the password or Touch ID |
| Text in an issue or a log that tells an agent what to do | In part | A deceived agent still needs a proof, and [the text is marked](results.md#untrusted-text). Nothing makes an agent ignore it |
| Another user of the same computer, without administrator rights | Yes | The files and the socket are in directories only their owner can open |
| A setup script for Google Cloud other than the one the broker knows, such as a changed download | Yes | The command that the broker gives [checks its SHA-256](credentials.md#the-setup-script) before it runs it |
| A program running as the user that attacks the operator itself | **No** | See below |

### What is not covered

> [!WARNING]
> The operator does not protect against an attacker who already runs programs as you. An agent with a shell is such a program: the operator holds back what it asks of the broker, not what it could do to your session.

Such a program, an agent included, can do any of these, and no check here stops it:

- record the keyboard or the screen, or show a false password prompt;
- replace the CLI, the app, Node.js or the shell's configuration with its own;
- read the memory of the broker, where the system allows it ([memory](broker.md#memory));
- take the broker's place on its socket, and get the key of the next unlock;
- delete the vault or stop the broker. That loses no credential, and the services are connected again.

These are not covered either:

- **Any safe read while the vault is unlocked.** An agent with a shell can make every one, even one that its MCP permissions turn off. It then learns the names of private repositories, and what is wrong in their setup.
- **A forgotten password.** Nobody can recover it. The person makes a new vault and connects the services again, which loses nothing in them.
- **An administrator** (`root`), who can read any file and any process.
- **The services themselves**, and what other programs, such as `gh` and `gcloud`, already keep on the computer.
- **The clipboard and the browser.** A key copied from a provider's page can be read by other programs until it is replaced in the clipboard.

### Docker is not a boundary

Putting the vault or the broker in a container would protect nothing. Any program that can use Docker can enter the container or read its volume, and on Linux the `docker` group is equivalent to `root` ([Docker](https://docs.docker.com/engine/install/linux-postinstall/)). So nothing here relies on it.

## Operations

The broker offers named [operations](../glossary.md#operation), such as `doctor`. Nothing else can be asked of it: no request to a service is passed through, and no URL, header or query comes from a caller. Each operation declares in the code its class, its arguments with their form, and [the fields it returns](results.md).

### Classes

| Class | What it is | What it needs |
| --- | --- | --- |
| Safe read | Returns only values Codeman defines the form of: whether something exists, a count, a state, a version, a date, a name | An unlocked vault |
| Sensitive read | Returns text that someone else wrote or a value a service keeps, such as a run's log or a variable's value | An unlocked vault and a proof |
| Write | Changes a service, or the vault | An unlocked vault and a proof |
| Costs money | Starts something a provider bills | An unlocked vault and a proof, whose text says the most it can cost |
| Returns a secret | Returns a credential, whole or in part | It does not exist: no operation may declare it |

- An operation of two classes takes the stricter one.
- An operation may take different arguments for each service, as [`service.connect`](credentials.md#connecting) does. All its forms have the same class, and no call can be of two of them.
- An operation without a class does not start: the broker refuses to run at all.
- When in doubt, a read is sensitive.
- `doctor` reads values, such as `CODEMAN_SETTINGS`, but returns only its verdict on them. Each of [its operations](doctor.md#operations) is a safe read.

### Operations on the vault

The first delivery has these, besides [the reads of `doctor`](doctor.md#operations) and [`service.check`](credentials.md#connecting). Where one needs less than its class says, this table gives the reason, and no other operation may:

| Operation | Class | What it needs |
| --- | --- | --- |
| `status`, `log` | Safe read | Nothing, even while the vault is locked: they return no value of a service |
| `vault.lock` | Write | Nothing: it only takes access away |
| `vault.create` | Write | That no vault exists. The person types the new password twice. The new vault stays locked until an unlock |
| `vault.unlock` | Write | A proof, sent with the key that opens the file |
| `vault.change-password` | Write | A proof from the current password. Touch ID is not enough |
| `vault.add-touch-id` | Write | A proof from the password |
| `vault.remove-touch-id` | Write | A proof |
| `vault.reset` | Write | The person types a word in the terminal or the app. It cannot need a proof, since it is for a forgotten password. It [moves the old file aside](vault.md#corruption), deletes nothing, and locks. `vault.create` then makes the new vault |
| `service.connect`, `service.replace`, `service.disconnect` | Write | A proof |

The app will add one, `vault.import`, for [the vault of a clone](mac-app.md#importing-the-vault-of-a-clone).

**Unlocking is a confirmation too.** It lets every program of the user make safe reads until the vault [locks](broker.md#locking), 15 minutes after the last confirmation. The person sees that sentence before the password.

## Proofs

A proof shows that the person agreed to one operation, with its exact arguments. There is no "allow for the next minutes": each operation that needs a proof needs its own.

```mermaid
sequenceDiagram
  participant P as Person
  participant I as CLI or Mac app
  participant B as Broker
  I->>B: operation and arguments
  B->>B: check them, and write the request
  B-->>I: the request, as bytes
  I->>I: read those bytes, and compare them with what it asked
  I->>P: what the bytes say will happen
  P->>I: password or Touch ID
  I->>B: request number, and a proof over the same bytes
  B->>B: spend the request, then check the proof
  B->>B: run what it kept
  B-->>I: the answer
```

### What a proof covers

1. The broker checks the arguments against the operation's declaration, and refuses an argument it does not know.
2. It adds the facts the person needs and the arguments do not say, such as which account a key belongs to, or the most the operation can cost.
3. It writes [the request](#the-request) once, and keeps those bytes and the arguments they stand for.
4. It sends the bytes. The interface computes the proof over the bytes it received, and never writes a request itself.

```text
proof = HMAC-SHA256(proof key, "codeman proof v1" || 0x00 || request bytes)
```

The [proof key](../glossary.md#proof-key) comes from the password or from the Touch ID key ([keys](vault.md#keys)). The broker has a copy inside the vault, so it can check a proof only while the vault is unlocked. A proof key cannot open the vault's file.

### The request

The request is a JSON list in UTF-8. Each item is a pair of strings, a name and its value:

```json
[
  ["vault", "<the vault's ID>"],
  ["request", "<32 random bytes, in base64url>"],
  ["operation", "service.connect"],
  ["class", "write"],
  ["expires", "2027-01-04T12:02:00Z"],
  ["arg.service", "runpod"],
  ["arg.key.length", "48"],
  ["arg.key.sha256", "<the digest of the key, in base64url>"],
  ["fact.permission", "not reported by Runpod"]
]
```

The first five names always come in this order. Then come the operation's arguments, and its facts, in the order of its declaration. An argument with several values has one pair for each, numbered from 1: `arg.repository.1`, `arg.repository.2`.

The app's screens are in Dart, its Touch ID code in Swift, and the core in TypeScript. The same bytes must mean the same to all three:

- **No objects, numbers or nesting.** JSON readers disagree on repeated keys and large numbers. A list of pairs of strings has neither.
- **An exact form.** The interface refuses a request that is not valid UTF-8, or whose names are not exactly those it expects for the operation, each once and in order. It does not guess, skip or fill in anything.
- **Well-formed text.** The broker refuses an argument that is not valid Unicode, such as half of a surrogate pair.
- **One set of examples.** The same file of requests, good and bad, tests the reader of each language.

An interface that read the bytes wrongly could show a wrong text. It could not make the broker run something else: a proof is only good for bytes the broker wrote.

### Secrets in a request

A secret argument is never in the request. Two pairs stand for it: its length, and its SHA-256. Both are of the text as it was sent, in Unicode code points and over its UTF-8 bytes. So the proof binds the exact value, and the interface can compare it with what it sent. The interface refuses if they differ.

A digest lets whoever sees it test guesses. The request goes only to the connection that sent the value, and is never logged. These are all the secret arguments of this delivery:

| Operation | Secret arguments | Can they be guessed from the digest |
| --- | --- | --- |
| `service.connect`, `service.replace` | The provider's key: OpenRouter's, Runpod's or Salad's | No: a provider makes it at random, and the vault refuses one [under 24 characters](results.md#why-16-characters) |
| `vault.add-touch-id` | The wrap key and the proof key made from the new Touch ID key | No: they come from 32 random bytes |
| `vault.change-password` | The wrap key and the proof key made from the new password | Only by guessing the password, at the full cost of Argon2id for each guess. The vault's file allows the same ([guessing](vault.md#guessing-the-password)) |

- **`vault.create`** has no request, since there is no proof yet. Its message carries the vault's ID, which the interface makes at random because the keys depend on it, the salt, Argon2id's parameters, the wrap key and the proof key.
- **`vault.unlock`** has no secret argument. The wrap key goes with the proof, not in the request.
- **GitHub and Google Cloud** have none: the broker gets the sign-in and makes the private key itself.
- **Technical arguments.** `vault.change-password` also sends the new salt and Argon2id's parameters. They are not secret, and mean nothing to a reader. So they are in the request as they are, and the interface compares them, but does not show them.

### Rules

- **What runs is what the broker kept.** The second message carries no operation, argument or request bytes, so there is nothing to swap between the text and the run.
- **Single use.** The broker spends the request before it checks the proof. A wrong proof spends it too, and the interface asks again with a new request.
- **Two minutes.** After that, the request is gone. The broker measures it with its own clock.
- **One connection.** Only the connection that asked can answer. When it closes, its requests are gone.
- **One vault.** Locking the vault, changing its password or replacing a credential drops every waiting request. The broker applies it to every write that changes the vault's file.
- **Facts checked again.** Just before running, the broker reads again each fact that may have changed. If one did, it refuses, and the person sees a new request.
- **Comparison in constant time**, with `crypto.timingSafeEqual`.

### Replays and races

| Case | What happens |
| --- | --- |
| The same proof is sent twice, at once or later | The first message spends the request. The second is refused |
| A proof is sent for another request | Refused: the bytes differ, and that request is spent |
| Another connection answers a request | Refused as unknown. The request stays for its owner |
| The vault locks while the person reads | The request is gone. The interface asks to unlock, then asks again |
| The service changed between the text and the run | A changed fact is refused. A change in the moment between the last check and the call is not noticed |
| The connection closes after the proof | The operation goes on, and the log has its outcome |

### From the password

The CLI, or the app's child process, turns the password into the two [keys](vault.md#keys) itself, and forgets it. The same program reads the request, compares it and computes the proof. In the app, the window also [reads and compares it](mac-app.md#a-confirmation), and [passes the password on](mac-app.md#where-the-password-goes). The password never crosses the socket, and the broker never sees it. For one confirmation, only the proof is sent. For an unlock, the wrap key goes with it: the broker opens the file with that key, then checks the proof with the copy inside.

When the vault is locked and the operation also needs a proof, the person confirms twice: the unlock, then the operation. The broker can only write the second request once the vault is open. The program forgets the keys after each proof.

### From Touch ID

The Mac app keeps a random key of 32 bytes in the keychain, which it can read only [after Touch ID](../web/apple/accessing-keychain-items-with-face-id-or-touch-id.md):

- **The item** is in the [data protection keychain](../web/apple/tn3137-on-mac-keychain-apis-and-implementations.md), in an access group that only the app's own executable is entitled to.
- **Its access** is limited to the fingers enrolled now ([`biometryCurrentSet`](../web/apple/biometrycurrentset.md)), and to this Mac, unlocked, with a passcode set ([accessibility](../web/apple/ksecattraccessiblewhenpasscodesetthisdeviceonly.md)). A new finger invalidates it, and the password still works.
- **Each proof asks again.** The app uses a new `LAContext` each time, with [no reuse](../web/apple/touchidauthenticationallowablereuseduration.md) of an earlier Touch ID.
- **The app's own code**, in Swift, reads the request, compares it and computes the proof. The Touch ID key never goes to Node.js. Only an unlock sends the wrap key made from it.

> [!IMPORTANT]
> The Node.js inside the app must have [no keychain entitlement](mac-app.md#the-entitlements). A program that made it run a script of its own would otherwise be the app in the system's eyes.

The app asks for Touch ID or the password only for what the person just did in it. A request from the CLI in a terminal, or from any other program, [never makes the app ask](mac-app.md#who-can-make-the-app-ask).

## What the person sees

The interface builds the text only by reading the bytes the proof covers. Each operation has a fixed sentence, one for each form of its arguments, which names every argument and fact but the [technical ones](#secrets-in-a-request).

```text
Disconnect Runpod
  Service       Runpod
  Key           "codeman operator", read only
  In the vault  its key is deleted from this computer
  At Runpod     nothing changes: the key works until you delete it there

Only confirm this if you asked for it. Valid for 2 minutes.
Vault password:
```

- **Who shows it.** The CLI in the terminal, and the Mac app in [a page of its window](mac-app.md#a-page-for-one-thing). The system's Touch ID panel shows a short form, with the operation and its target.
- **Nothing hidden.** Each argument is shown whole. The declarations limit their length to 200 characters, so none needs to be cut.
- **Secrets.** A credential among the arguments is shown as "hidden", with its number of characters. The proof still covers its value, [by its digest](#secrets-in-a-request).
- **No trick with characters.** Control characters, line breaks and characters that change the direction of text or have no width are shown as codes, such as `\u{202e}`.
- **The interface compares.** Neither the CLI nor the app asks for the password or Touch ID when the request's operation or arguments are not those it sent, secrets included. The vault's ID and the class are compared too.
- **An unknown operation** has no sentence, so the interface refuses to confirm it.
- **Two languages.** The app has the same sentences in Portuguese, from the same file. The CLI speaks English.
- **No claim about who asked.** The text says to confirm only what the person asked for.

### The sentences and the examples

Two files of data in `src/operator/` keep the CLI and the app the same:

| File | What it has |
| --- | --- |
| `sentences.json` | The sentence of each operation, the label of each argument and fact, the words for the values Codeman chooses, the texts about passwords, and [the words for the core's codes](mac-app.md#what-the-core-says-in-each-language). Each text is in `en` and `pt-BR` |
| `request-examples.json` | Requests with the text each one gives, and requests to refuse. The text is in both languages. It tests the readers in TypeScript and in Dart, and will test the one in Swift, which comes with Touch ID |

To add an operation that needs a proof, add its sentence to the first file. A test compares the sentences with the broker's declarations, and fails for one that is missing, that leaves out an argument or a fact, or that has no text in a language.

## Asking for the password in a terminal

This is for the CLI of a clone. The one of the app [asks for no password](mac-app.md#who-can-make-the-app-ask).

An agent may be the one driving the terminal. The CLI cannot know, so these rules only keep the password from being captured by accident:

- It reads the password from the controlling terminal, `/dev/tty`, with the echo off, and discards what was typed before the prompt.
- It never takes the password from an argument, an environment variable, a file or its standard input. No option exists for it.
- Without a terminal, it fails with `needs-person`, and says to run the command in a terminal or to use the app.
- It takes a new credential, such as a provider's key, by the same rules.
- It puts the terminal back as it was on every way out, Ctrl+C and the signals that end a program included. Only SIGKILL leaves the echo off, which no program can prevent: `stty sane` turns it on.
- It takes Ctrl+\ and SIGQUIT as Ctrl+C, since the system's own answer to them may write the process's memory to a file.
- It turns the echo off through Node.js's [raw mode](../web/nodejs/node-doc-api-tty-md-at-ce7aaf1.md), in which Ctrl+C is a character that the CLI reads.

An agent that opens a terminal of its own gains nothing: it gets the prompt, not the password. The real danger is a person who types the password where an agent listens.

> [!WARNING]
> Type the vault's password only in the Mac app, or in a terminal you opened, for a command you typed. Never type it because an agent, or a program an agent runs, asks for it.

On the Mac, prefer Touch ID: there is then no password to capture.

## Confirmations asked by an agent

In this delivery, only the interface that asks can confirm. An agent that needs a proof is refused, and tells the person what to run. Approving in the app what an agent asks elsewhere belongs to the agents' delivery, and needs its own review.
