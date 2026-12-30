---
status: in progress
created_at: 2026-12-29T13:47:56-03:00
updated_at: 2026-12-30T19:55:31-03:00
commit: e87b134
---

# Operate Codeman from an app and a CLI

## Goal

A person can see, from an app or a terminal on their computer, whether each service Codeman relies on is set up correctly. The credentials this needs stay in an encrypted vault, which neither agents nor common credential-stealing malware can read from the user's directory.

This plan delivers the vault, the read-only diagnosis and the Integrations screen. The [later deliveries](#later-deliveries) build on them, each with a plan of its own.

## Context

### The problem

- Codeman's setup spans GitHub, Google Cloud, Firebase and up to three model providers. A person follows [Installation](../installation/setup.md) by hand, then learns what is wrong from a run's log ([Check the setup](../installation/setup.md#6-check-the-setup)).
- [Upgrading](../installation/upgrading.md) is a long page that each repository's owner reads and applies by hand.
- The tools used today, `gh` and `gcloud`, leave credentials in the user's directory. Any program or agent running as the user can read them there.
- Agents on the person's computer cannot ask about Codeman without those credentials.

### What the maintainer asked for

- Validate the external configuration of every service, in every organization and repository that uses Codeman.
- Keep the services' credentials out of reach of malware and of agents.
- Give local agents an MCP server whose every tool has a permission, with only the safest queries on at first.
- Protect sensitive information in what the tools return.
- Guide the person through setup and upgrades, or do them for the person when asked.
- Prepare Codeman to run on the person's own machine instead of GitHub Actions, on any operating system.

### What the code gives

| Area | Today | Use here |
| --- | --- | --- |
| Google | `serviceAccountTokens` trades an OIDC token for a service account's token (`src/store/google.ts`) | The same exchange, with a token the vault signs |
| Settings | Parsed and validated in `src/settings.ts` | `doctor` validates `CODEMAN_SETTINGS` with the same code |
| Backend | Paths and fields in `src/store/layout.ts` | Reading runs and spend |
| MCP | A server without dependencies, over a Unix socket (`src/mcp.ts`) | Delivery 2 |
| Runtime | One interface for where Codeman runs (`src/runtime/runtime.ts`) | Delivery 5 |
| Dependencies | Two at runtime | The core adds none |

### What was checked

Four points decided whether the app can do the setup itself. Each was checked in the services' documentation on 2026-12-29. Nothing was tried against a real account: [step 1](#1-try-the-risky-parts) does that.

| Question | Answer | Consequence |
| --- | --- | --- |
| Can the app create a GitHub App, and get its private key without a downloaded file? | Yes. The [manifest flow](../web/github/registering-a-github-app-from-a-manifest.md) returns the key to the program that started it, within one hour | The person confirms once, on GitHub. The manifest has no field for the [device flow](../web/github/modifying-a-github-app-registration.md#enabling-or-disabling-the-device-flow), which is a checkbox on GitHub |
| Can a person's sign-in write the organization's secrets? | Yes. GitHub lists `PUT /orgs/{org}/actions/secrets/{secret_name}` for user access tokens, under the App's organization permission "Secrets" ([source](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps#organization-permissions-for-secrets)) | A value must be [encrypted with libsodium](../web/github/encrypting-secrets-for-the-rest-api.md). Node.js has neither the cipher nor the hash size this needs, so delivery 3 needs a package or code of our own |
| Can a Firebase project be created without the console? | Yes, in two calls: create a Google Cloud project, then [`projects.addFirebase`](../web/firebase/method-projects-addfirebase.md) ([guide](../web/firebase/set-up-and-manage-a-firebase-project-using-the-management-rest-api.md)) | The person needs permission to create projects |
| Can the app reach Google without leaving a credential in the user's directory? | Yes, and without any Google credential at all. Google accepts an identity provider whose [public keys are uploaded](../web/google-cloud/configure-workload-identity-federation-with-other-identity-providers.md) | The vault holds the private key, and signs its own short-lived tokens ([decision 9](#9-how-the-vault-reaches-google-cloud)) |

### The threat model

| Threat | Covered | How |
| --- | --- | --- |
| Malware that collects known files, such as `~/.config/gh` and `~/.config/gcloud` | Yes, as far as the password is strong | Nothing readable is on disk: the vault's file is encrypted |
| An agent that reads files, environment variables or logs by accident | Yes | No credential is in them, and no operation returns one |
| An agent with a shell that asks the broker on purpose | Yes, for anything beyond a safe read | The broker asks for a proof only the person can give ([decision 10](#10-how-the-person-unlocks-and-confirms)) |
| Text in an issue or a log that tells an agent what to do | In part | Permissions limit what a deceived agent can call; the text is marked as untrusted |
| An attacker already running as the user, who records the keyboard or reads another program's memory | **No** | The documentation says so |

> [!IMPORTANT]
> Docker does not protect the vault. Any program that can use Docker can enter a container or read its volume, and on Linux the `docker` group is equivalent to root ([Docker](https://docs.docker.com/engine/install/linux-postinstall/)). So the vault does not depend on it.

### The design

```mermaid
flowchart LR
  subgraph callers["Callers, never trusted with a credential"]
    app["App (Flutter)"]
    cli["CLI"]
    mcp["MCP server<br/>(delivery 2)"]
  end
  subgraph core["Core (Node.js)"]
    broker["Broker: operations,<br/>confirmation, redaction, log"]
    vault[("Vault<br/>encrypted file")]
  end
  app --> broker
  cli --> broker
  mcp -.-> broker
  broker --- vault
  broker --> github["GitHub"]
  broker --> google["Google Cloud"]
  broker --> models["OpenRouter, Runpod, Salad"]
```

- **The broker** is the only process that decrypts the vault. It offers named operations, such as "check the backend". No operation returns a credential.
- **Every caller is treated as an agent would be.** The broker cannot tell the person's terminal from an agent's, so it never relies on who is calling. An agent with a shell can therefore make any safe read while the vault is unlocked, even one its MCP permissions turn off.
- **Each operation has a class**, which decides what it needs:

  | Class | Example | At first |
  | --- | --- | --- |
  | Safe read | Whether a variable exists | Allowed while the vault is unlocked |
  | Sensitive read | A run's log | Needs a proof |
  | Write | Open an upgrade's pull request | Needs a proof; delivery 3 |
  | Costs money | Start a pod | Needs a proof; delivery 3 |
  | Returns a secret | Read a key | Does not exist |

- **What an operation returns is protected in layers:**
  1. Each operation declares the fields it returns. A field nobody declared is dropped.
  2. Fields that a service's documentation calls sensitive are masked, with the page recorded in `docs/web/`.
  3. Any value held in the vault is replaced by a placeholder, wherever it appears.
  4. Known credential formats, such as `ghp_` and `sk-or-`, are replaced too.
- **Every call is logged**, refused ones included, without the values it returned.

### The interface

The maintainer approved a navigable prototype. Its shape:

- A side menu with Material Symbols icons: Integrations, Vault, Agents, Versions, Execution, Spend, Log, CLI and Appearance.
- **Integrations** as a diagram of blocks, one per service, whose inner units link to what they depend on. A list shows the same content.
- Lenses highlight problems, a run's path, credentials or agents. With many repositories, the diagram shows those with a problem and groups the rest ("36 up to date").
- **CLI** is a screen of its own, a terminal that runs Codeman's commands only.
- A sober look: Libre Franklin, small corners, and a choice of themes with light and dark modes.

This delivery ships Integrations, Vault, Log, CLI and Appearance. The other items appear with the delivery that makes them work.

## Decisions

### Answered

The maintainer answered these on 2026-12-29:

1. **Interface.** **Answer:** the prototype, as described in [The interface](#the-interface).
2. **Threat model.** **Answer:** protect against credential-stealing malware and accidental reads. An attacker already active as the user is out of scope, and the documentation says so.
3. **App framework.** **Answer:** Flutter, for several platforms.
4. **Core language.** **Answer:** TypeScript on Node.js for the broker, the CLI and the MCP server, reusing `src/`. Flutter is only the interface.
5. **Distribution.** **Answer:** on the Mac, the Mac App Store, since 2026-12-30 ([decision 18](#18-the-mac-app-store-or-a-direct-download)). The first answer was a direct download, signed with a Developer ID and notarized. Phones get a companion app, after the desktop.
6. **Order.** **Answer:** the vault, the diagnosis and Integrations first; then MCP, fixes and upgrades; local execution last.

### Asked in this plan

The maintainer accepted each recommendation on 2026-12-29, decision 8 after it was changed to fit pools. The same day, the maintainer set how the work is done:

- subagents implement the steps, and the main agent coordinates and reviews them;
- the work is committed on `main`, without asking for each commit, until the plan is completed. Pushing still needs to be asked for.

#### 7. What this plan covers

- a) **Only the first delivery, with a plan for each later one.** Each is reviewed with what the previous one taught.
- b) Everything in one plan. The later parts would be guesses, revised many times.

**Recommendation:** a.

**Answer:** a, on 2026-12-29.

#### 8. How the vault reaches GitHub

- a) **A second GitHub App, the "operator", one for each [pool of organizations](../glossary.md#pool-of-organizations).** An organization without a pool is a pool alone. The App is created from the app, in one member, and installed on the others. It starts with read-only permissions, and each organization's owner approves more when a delivery needs them.
- b) The same, with one operator App in each organization. A person who runs a pool would create, and sign in to, one App per member.
- c) Widen the App that runs Codeman. Its key is in GitHub Actions, so a leaked run token could then change the organization's secrets.
- d) One App published by Codeman for everyone. Setup is shorter, but every organization would trust a key that Codeman's maintainers hold.

**Recommendation:** a. The first version of this plan recommended b, which did not consider pools.

- **The App that runs Codeman does not change.** Its installations, key, secrets and variables stay as they are, so a pool that shares it keeps working. The operator App is not used by any run.
- **In a pool, the operator App is public**, since a private App can only be installed on [the account that owns it](../web/github/making-a-github-app-public-or-private.md). Public means that anyone may install it, not that anyone sees the pool: a sign-in reaches only what both the person and the App can.
- **Its private key is discarded** when the App is created, since the vault acts only through a person's sign-in. So, unlike the App that runs Codeman, it adds no key that reaches every member ([risk 8](../security/risks.md#8-a-pool-shares-one-app-key)).
- **Another person of the pool, on another computer,** signs in to the same App with the device flow, which needs no secret. An owner ticks **Enable Device Flow** once for that.

The person signs in through the browser, with [PKCE](../web/github/generating-a-user-access-token-for-a-github-app.md), and no extra step on GitHub. The token lasts 8 hours, and the [refresh token](../web/github/refreshing-user-access-tokens.md) 6 months; both stay in the vault.

**Answer:** a, on 2026-12-29.

#### 9. How the vault reaches Google Cloud

- a) **The vault is an identity provider of its own.** It creates a key pair, and the public half is uploaded to a workload identity pool made only for it. The vault signs a token that Google trades for one of a read-only service account, valid for up to an hour. This is how Codeman's jobs reach the backend today, with GitHub's tokens.
- b) A service account key in the vault. It is simpler, but it is a permanent credential that works anywhere if copied.
- c) The person's Google sign-in in the vault. It can do everything the person can, in every project.

**Recommendation:** a. An owner sets it up once, by running a script in [Cloud Shell](https://shell.cloud.google.com). The app shows the script first, and it only creates or changes the pool, the provider, the account and its read-only roles. No Google credential ever reaches the computer.

> [!WARNING]
> The operator never uses the workload identity pool of Codeman's jobs. Every identity of that pool may act as [Codeman's service account](../installation/backend-maintenance.md), which writes to the backend. A pool of its own leaves the jobs' provider and its condition untouched.

A pool of organizations shares one backend, so this is done once for all its members.

**Answer:** a, on 2026-12-29.

#### 10. How the person unlocks and confirms

- a) **A vault password everywhere, and Touch ID in the Mac app.** The password becomes the key through Argon2id, [built into Node.js](../web/nodejs/node-doc-api-crypto-md-at-955266b.md) since 24.7. The app keeps a second key in the keychain [behind Touch ID](../web/apple/accessing-keychain-items-with-face-id-or-touch-id.md). A confirmation proves one of the two for that one operation.
- b) Only the system's biometrics. The CLI alone, and Linux, would have no way to confirm.
- c) Only the system's keychain, without asking. Any agent could then use the vault.

**Recommendation:** a. The vault locks after 15 minutes without use, when the computer sleeps, or on request. There is no recovery: a forgotten password means connecting the services again, which loses nothing in them.

**Answer:** a, on 2026-12-29.

#### 11. Adding Flutter

- a) **Flutter 3.50.4 pinned, with no package from pub.dev.** The Mac's Touch ID and keychain calls are a few lines of Swift in the app's own project. The Libre Franklin font and the icons used are files in the repository, with their licenses.
- b) Flutter with `local_auth`, `flutter_secure_storage` and `material_symbols_icons`. It is less code, and three more projects to audit and follow.

**Recommendation:** a. See the [audit](#audit).

**Answer:** a, on 2026-12-29.

#### 12. How the app talks to the core

- a) **The app starts the core as a child process, and they exchange JSON lines.** Nothing listens on the network, and Node.js deals with the socket of each system.
- b) A local HTTP server. Any page in the browser and any program can try to reach it, so it needs its own defenses.

**Recommendation:** a.

**Answer:** a, on 2026-12-29.

#### 13. How the core is shipped

- a) **The official Node.js binary inside the app, with Codeman's bundle.** Its checksum is verified, and it is signed again with the app.
- b) Node.js's single executable. Its documentation still marks the feature as in [active development](https://nodejs.org/docs/latest-v24.x/api/single-executable-applications.html).
- c) Ask the person to install Node.js. It is one more step, with a version the app does not control.

**Recommendation:** a. Without the app, the CLI runs from a checkout with Node.js 24.7 or later.

**Answer:** a, on 2026-12-29.

#### 14. Where the code lives

- a) **This repository:** the core in `src/operator/`, the app in `app/`. `doctor` and the workflows it checks change together. The new code never enters `dist/`, which the action runs.
- b) A repository of its own. The action's checkout stays smaller, but every change to settings or templates needs two pull requests.

**Recommendation:** a.

**Answer:** a, on 2026-12-29.

#### 15. Platforms of this delivery

- a) **The app on macOS, and the CLI on macOS and Linux.** The Mac app is built for Apple Silicon and Intel.
- b) macOS, Windows and Linux at once. Windows needs its own confirmation, its own local channel, and a signature that costs money or a place in the Microsoft Store.

**Recommendation:** a. macOS 26 is the last version for Intel Macs, and Flutter is [phasing out Intel](../web/flutter/supported-deployment-platforms.md), so the Intel build ends when Flutter's support does.

**Answer:** a, on 2026-12-29.

#### 16. Languages of the app

- a) **English and Brazilian Portuguese**, from a table in the app. The CLI and the documentation stay in English.
- b) English only.

**Recommendation:** a.

**Answer:** a, on 2026-12-29.

#### 17. Flushing the vault's file, or Node.js's permission model

Found in step 3. The design asks for both, and Node.js refuses it: with [`--permission`](../web/nodejs/node-doc-api-permissions-md-at-ce7aaf1.md), `fsync` fails with `ERR_ACCESS_DENIED`, on Node.js 24.21.0 and on 24.24.0. The broker could not save a vault.

- a) **Keep `--permission`, and write the file with `O_SYNC`.** The broker still cannot start a program, or touch a file outside its directory. The directory is not flushed, and on a Mac the drive may still hold the data in its cache. So a power cut during a write may bring back the earlier vault, or in rare cases damage the file. The person then signs in to GitHub again, or connects the services again. A crash of the broker alone loses nothing.
- b) Keep the flush, and drop `--permission`. The vault resists a power cut, and a mistake in the broker's code is no longer held back.

**Recommendation:** a. What it may lose can be made again in minutes, and nothing in the services is lost.

**Answer:** a, on 2026-12-29.

#### 18. The Mac App Store, or a direct download

Asked again on 2026-12-30. The first recommendation was a direct download, because the App Sandbox keeps an app from the Docker installed on the Mac, which local execution would need. It did not consider a virtual machine of the app's own, which [works in the sandbox](#the-app-sandbox).

- a) **The Mac App Store, with the direct download as the fallback.** The app is [sandboxed](../web/apple/app-sandbox.md) from its first version, so one app serves both ways. The store signs and updates it. App Review decides whether it is accepted.
- b) Only the direct download. No review, and no sandbox required. The person has to trust a file from a page, and follow its updates.

**Recommendation:** a.

What it changes:

- **The password.** The sandbox does not let a program turn off the terminal's echo. So with the app, the password or Touch ID is asked for only in the app's window. The CLI from a clone stays as it is, for Linux and for a Mac without the app.
- **The vault.** The app cannot read `~/Library/Application Support/Codeman/`, so its vault is in [a container](../web/apple/accessing-files-from-the-macos-app-sandbox.md) of its own. The person creates it again, or imports the one they have.
- **Processes.** Nothing keeps running after the person quits the app, the broker included ([rule 2.4.5](../web/apple/app-review-guidelines.md)).
- **Local execution.** Delivery 5 uses a Linux virtual machine of the app's own on the Mac, and not Docker.

> [!WARNING]
> [Rules 2.4.5 and 2.5.2](../web/apple/app-review-guidelines.md) forbid downloading code that changes what the app does. To stay inside them, the Linux image would go inside the app, and a repository's code would run only in the virtual machine. Whether that is enough, only App Review can say. Apps that run Linux in a virtual machine are in the store, such as [UTM](https://apps.apple.com/app/id1538878817) and [Mini Virtual Machine](https://apps.apple.com/app/id1632354276).

**Answer:** a, on 2026-12-30.

#### 19. The design of the sandboxed app

The maintainer approved each recommendation on 2026-12-30:

| Question | Answer |
| --- | --- |
| How the app confirms what the CLI asks | It does not: no request goes from one to the other. The CLI that comes with the app reads and locks. To unlock, it says to do it in the app, and waits. Connecting and changing happen in the app. So [a request from another program never makes the app ask](../operator/security.md#from-touch-id) stays true, and an agent cannot open the window at will |
| Where things are | The vault and the log in the app's container, and only the socket in the container of an [app group](../web/apple/app-groups-entitlement.md). The app needs macOS 14 or later |
| A vault that exists | The app has a vault of its own, with its own broker. It can import the one of a clone once, into a new vault. It is a move, since GitHub's refresh token works only once |
| How the CLI of the app is started | Through a small signed program inside the app. The person makes the link: the app installs nothing |
| When the person quits the app | The vault locks and every process ends, also on closing the last window. The CLI of the app needs it open |
| Entitlements | The smallest set for each of three programs, all under the hardened runtime |

Building the base changed two details, which [the design](../operator/mac-app.md#the-life-of-the-broker) now has:

- Quitting closes the pipe of the app's child process, instead of asking for the lock first. So a quit and a crash end in the same way.
- The app's broker does not end after a minute without a connection, since the app would start another each time.

#### 20. The components of the screens

Asked on 2026-12-30. Flutter 3.50 [deprecated its own Material components](../web/flutter/migrate-to-standalone-material-ui-and-cupertino-ui-packages.md), and moved them to a package on pub.dev. Decision 11 allows no package from there.

- a) **Allow `material_ui` 1.14.0, pinned.** It is the same code, by Flutter's team, under BSD-3-Clause, with no known vulnerability on that day. It brings `cupertino_ui`, by the same team, and `intl`. The screens get fields, menus and dialogs that already work by keyboard and with a screen reader, and take the look of the prototype through a theme.
- b) The deprecated components of the pinned Flutter. Nothing new enters, but Flutter will remove them, and the screens then change to a.
- c) Components of our own, on Flutter's base. Nothing new enters, and we write and test the accessibility of every field, menu and dialog.

**Recommendation:** a. No other package from pub.dev is allowed by it.

**Answer:** a, on 2026-12-30.

#### 21. Pages instead of dialogs

Asked on 2026-12-30, after the maintainer used the Vault screen. A dialog over a page mixes two things to read, and gets worse as both get longer, as Integrations will.

- a) **Pages.** Each confirmation and each form takes the whole window.
- b) Dialogs over the page, as first built. The person still sees where they were.

**Recommendation:** a, with these rules for the whole app:

1. Nothing covers anything. A confirmation or a form takes the whole window, without the side menu, in one column at the center.
2. The way out is always the same: an arrow at the top to go back, and Cancel beside the main button. Escape does what Cancel does.
3. Going back cancels the request. The page before comes back with its password fields empty.
4. A flow of several pages says which step it is on.
5. Short notices, such as a wrong password, stay in the page.

The page before is out of sight, so each page says by itself what will change, and where.

**Answer:** a, with the five rules, on 2026-12-30.

## Audit

Checked on 2026-12-29, for decision 11.

| Subject | Finding |
| --- | --- |
| What it is | Google's framework for apps on several platforms, with the Dart language. Needed because decision 3 chose it; the alternative, a web page in a system window, was not chosen |
| License | BSD-3-Clause, for Flutter and for Dart |
| Maintenance | Google, with frequent releases: 3.50.4 is from 2026-12-21, eight days before this audit, and is the fourth fix of 3.50 |
| Vulnerabilities | One of high severity in 2026: [forged TLS certificates](../web/dart-lang/tls-mitm-vulnerability-on-android-windows-and-linux-due-to-compromised-emudhra-i.md) on Android, Windows and Linux, fixed in 3.47.8. In this design the app opens no connection of its own |
| Packages it brings | `characters`, `collection`, `material_color_utilities`, `meta` and `vector_math`, all by the Dart and Flutter teams, pinned by the lockfile |
| Install | An archive, checked against the SHA-256 of Flutter's [release list](../web/tools/flutter.md); never a script piped into a shell |
| Data it sends | The `flutter` tool sends usage and crash reports [unless turned off](../web/flutter/flutter-crash-reporting.md). `flutter --disable-analytics` is part of the setup, on developers' machines and on CI. This concerns the tool |
| Permissions | It runs on the developer's machine and on CI. A build that signs also has access to the signing key |

SHA-256 of the pinned macOS archives, from the release list:

- x64: `e8bda45ddb055a6358e5d466f98390a713e52de3703980fd248e9660be03a539`
- arm64: `1a2b7f8d79929ac65234d9e779f88be6f7ef94b1244abd694637c371ed72f8ed`

The machine used to write this plan has Flutter 3.47.1, which the vulnerability affects on other platforms. It must move to the pinned version before step 7.

## Steps

### 1. Try the risky parts

Try each on throwaway accounts or projects, and record the result here. Where one fails, its fallback applies, and this plan is updated before the code.

| To prove | Fallback |
| --- | --- |
| One public operator App, installed on two organizations, shows both to one sign-in | One operator App for each organization |
| GitHub accepts an address on this computer, `http://127.0.0.1:<port>`, for the manifest and for the sign-in; its [documentation](../web/github/about-the-user-authorization-callback-url.md) does not say | The person ticks **Enable Device Flow** once, and signs in with a code |
| Google trades a token signed by an uploaded key for a service account's token | Decision 9, option b, asked again |
| An app that carries Node.js passes Apple's [notarization](../web/apple/notarizing-macos-software-before-distribution.md), and Node.js runs in it | Decision 13, asked again |
| Touch ID releases a keychain item to the signed app, and to no other program | The password alone |

The maintainer runs what needs their accounts, and approves each creation first.

#### Results

Of 2026-12-29, on an Intel Mac with macOS 15.8:

| To prove | Result |
| --- | --- |
| One operator App for two organizations | Proven: one sign-in saw both, with the eight read-only permissions granted in each |
| An address on this computer | Proven, for the manifest and for the sign-in with PKCE. GitHub also accepted a port that was not registered, which the design does not rely on |
| Renewing the sign-in | It needs the client secret, and ends the previous token at once |
| An uploaded key | Proven, with an ES256 key and the issuer `https://operator.codeman.invalid`. Another subject, another key and an expired token were refused |
| The four read-only roles | Proven: they read Firestore, its rules, the pool, its provider and the project's policy, and could not write to Firestore |
| Node.js in a signed app | Proven for Node.js 24.24.0 on Intel, with one entitlement, `allow-unsigned-executable-memory`; `allow-jit` alone crashes. Not tried on Apple Silicon |
| Notarization | Not tried: it needs a Developer ID certificate, and only the fallback of [decision 18](#18-the-mac-app-store-or-a-direct-download) uses it |
| Touch ID | Proven. No other program tried could read the item: one of the same team, one signed by nobody, and the app's own Node.js with another script. The app got it after a finger, and not after Cancel |

#### What the design and the trials changed

- **The vault holds the operator App's client secret.** GitHub requires it to sign in through the browser and to renew that sign-in.
- **The App registers five fixed local addresses**, since GitHub does not accept a port chosen at random.
- **The vault locks before the Mac sleeps only while the app is open.** Node.js gets no notice of sleep, so otherwise it locks on waking, before answering.
- **Salad gives one key to each user.** A second Salad user for the operator is recommended, not required. The maintainer shares the jobs' user for now, and [the design](../operator/credentials.md#sharing-the-jobs-user) says what that costs.
- **Google's permissions take minutes to apply.** It refused the owner of a new project the creation of the pool, which worked later, and refused the first exchanges of a new account. The setup script and `service.connect` wait and try again on that refusal only.
- **Distributing the app also needs** an App ID and a provisioning profile, for the keychain that Touch ID protects.

The trials' GitHub App, Google project and keychain item were deleted on 2026-12-29. Only notarization has no result, and the Mac App Store does not need it.

#### The App Sandbox

Of 2026-12-30, for decision 18, on the same Mac. The trial apps were signed by nobody, so Apple's own signing and review are not covered.

| To prove | Result |
| --- | --- |
| A sandboxed app runs Linux | Proven, with the [virtualization entitlement](../web/apple/com-apple-security-virtualization.md). The runner's image started, and Node.js, HTTPS [through the Mac](../web/apple/vznatnetworkdeviceattachment.md) and the agent's jail worked in it. The kernel was Docker Desktop's, for the trial only |
| It reaches neither `~/.ssh` nor Docker's socket | Proven |
| Node.js as the broker | Proven: a Unix socket in the container, HTTPS, and a port for the GitHub sign-in |
| Node.js as a child process | Proven, with [the two entitlements](../web/apple/embedding-a-command-line-tool-in-a-sandboxed-app.md) that Apple gives. Under the hardened runtime, on Intel, it also needs `allow-unsigned-executable-memory`. With a sandbox of its own instead of `inherit`, it does not start |
| Asking for the password in a terminal | **Refused**: neither Node.js nor `stty` can turn the echo off |
| Apple silicon | Not tried |

Apple's [Containerization](https://github.com/apple/containerization) package needs Apple silicon and macOS 26, so the trial used the Virtualization framework itself, which [runs on both processors](../web/apple/creating-and-running-a-linux-virtual-machine.md).

**Done when** each row has a result in this plan, and what was created is deleted.

### 2. Write the security design

Create `docs/operator/security.md` and the pages beside it, with the threat model, the classes, the proofs, the vault's file format and what is not covered. Link it from the [security overview](../security/overview.md).

Written on 2026-12-29: [the operator's security](../operator/security.md). The maintainer approved it the same day, with two changes:

- The password has at least 8 characters, not 15. The app and the CLI [encourage 15 or more](../operator/vault.md#encouraging-a-long-password).
- The operator may share the Salad user of Codeman's jobs. A user of its own stays the recommendation.

**Done when** the maintainer has reviewed it, before any code of step 3.

### 3. Build the vault and the broker

Done on 2026-12-29, in `src/operator/`, with tests on macOS and Linux. Two things need the services, so step 4 adds them: the answers kept for 30 seconds, and the limit on calls to each service.

- The vault's file is encrypted with AES-256-GCM, under a random key that the password's key wraps. It is replaced atomically, and only its owner can read it.
- The broker listens on a Unix socket in a directory only the user can open, and locks itself as decision 10 says.
- A proof is bound to one operation and its arguments, and works once.
- Wrong passwords are slowed down, and logged.

**Done when** tests show that:

- the file holds no credential in clear, and a changed byte makes it unreadable;
- every operation of the list refuses to return a value held in the vault;
- a proof fails for another operation, for other arguments and on a second use.

### 4. Connect the services

Done on 2026-12-30, in `src/operator/`, tested against services on the same computer and a false `gcloud`. With real accounts, the maintainer connected and checked the five services, disconnected GitHub and Google Cloud and connected them again, and replaced the key of Google Cloud. All of it worked. Its answers and what it leaves to the next steps:

- **Permissions of a key.** Salad says that no key is read-only or for one organization. Runpod does not report what a key may do. OpenRouter says whether it is a management key, and not whether it is read only ([how each is checked](../operator/credentials.md#connecting)).
- **Roles.** The four of step 1 cover these reads, and Google's pages list only read permissions for each.
- **For step 6.** `src/store/google.ts` asks for a token that reaches only Firestore. `doctor` also reads the rules, the pool and the policy, which need [a wider scope](../web/firebase/method-projects-releases-get.md).

| Service | What the vault holds | Access |
| --- | --- | --- |
| GitHub | The operator App's sign-in (decision 8) | Read-only: metadata, contents, Actions, variables, the names of secrets, and the organization's installations |
| Google Cloud | The vault's private key (decision 9) | Read-only: Firestore, its rules, the pool and the project's policy. The step finds the smallest set of roles |
| OpenRouter | A management key for the operator only | [Read-only](../web/openrouter/management-api-keys.md), for the whole organization. The first version of this plan did not know of this level, which the maintainer pointed out on 2026-12-30 |
| Runpod | A key with the [Read Only](../web/runpod/manage-credentials.md) permission | Read-only |
| Salad | An API key | The recorded pages describe no permissions for a key. The step checks, and records the answer |

- Before coding, record the pages still missing in `docs/web/`, such as Firebase's API for rules.
- Refresh the recorded page of [GitHub App permissions](../web/github/permissions-required-for-github-apps.md), which lacks the organization's "Secrets". Approving this plan authorizes that refresh.

**Done when** each service can be connected, checked, replaced and disconnected, and disconnecting says what to revoke on the service's side.

### 5. Protect what operations return

Done. [What operations return](../operator/results.md) says what each layer finds and what stays uncertain, and [Sensitive fields](../operator/sensitive-fields.md) has the table. What it changed:

- **An error at the start.** When several brokers started at once, one could delete the socket of another that was still starting, which then ended with an error. This came from step 3, and is corrected.
- **For step 6.** `service.check` gives `account` and `organizations` as [untrusted text](../operator/results.md#untrusted-text), so the CLI shows them as such.

Implement the four layers of [the design](#the-design), with a table in `docs/operator/` of each service's sensitive fields and the page each comes from.

**Done when** a test runs every operation against answers full of planted credentials and unknown fields, and none comes out.

### 6. Write `doctor` and the CLI

The CLI is built, over the broker's operations, and [its page](../operator/cli.md) has its commands, its JSON and its exit codes. [`doctor`](../operator/doctor.md) is built too, tested against services on the same computer and used on a real setup. The step is done. What the CLI settled:

- **Starting it.** It runs from a clone through its launcher, and a link puts it in the `PATH`. `package.json` does not change.
- **The first vault.** Creating it leaves it locked, so the person types the password a third time to open it. Using the first keys again would go against [P-17](../operator/requirements.md).
- **On Linux,** the CLI shows the address of a sign-in, and the person opens it.
- **What `doctor` settled.** It ends with the code 4 when it finds a problem. Its Google token has [a scope that is not read-only](../operator/credentials.md#scopes), since Google has no narrower one for the identity pools, so there the account's roles keep it to reading. It asks for no more permissions on GitHub or Google Cloud, and says ["cannot tell"](../operator/doctor.md#what-cannot-be-seen) where it would need them. The broker reads the files of Codeman's jobs that hold the rules of settings and pipelines, instead of a copy of those rules.
- **What the first run on a real setup found.** `doctor` took the templates from before Codeman's own workflows, which work at the commit that they pin, for mistakes. It now reads both forms, and gives the older one [a warning](../operator/doctor.md#workflow-files).
- **What the maintainer asked for after connecting GitHub and Google Cloud.** Four changes:
  - the advice on disconnecting GitHub links to [the page that deletes the App](../operator/credentials.md#the-apps-pages), and not to the owner's list of Apps;
  - what the operator says of Codeman's documentation is a whole address, which a terminal opens;
  - [the setup script](../operator/credentials.md#the-setup-script) also [removes the vault's old keys](../operator/credentials.md#removing-a-key), when Google Cloud is replaced or disconnected, and `doctor` warns of those left. The maintainer replaced a key, removed the last one and connected again on a real project, on 2026-12-30;
  - the setup script is no longer pasted whole. One command downloads it at a pinned commit, checks its SHA-256 and runs it with the project and the public key. It is never piped into a shell, and the CLI first says what it does and where to read it.
- **On the real setup.** With GitHub and Google Cloud connected, on 2026-12-30, `doctor` found no problem in a pool of two organizations. It gave two warnings, both for the older workflow files.
- **For step 7, `doctor`.** The app reuses its run and its catalogue of sentences, and adds Portuguese to them.
- **For step 7.** The app shares [two files](../operator/security.md#the-sentences-and-the-examples): the sentences, to which it adds Portuguese, and the examples of requests, which also test Dart and Swift. The broker writes some facts and all its advice in English, so the step decides how the app shows them in Portuguese.

- Commands: `status`, `doctor`, `connect`, `vault`, `log` and `help`. Each has a `--json` output, with a version in it.
- `doctor` checks, for each organization and repository, the causes that [Check the setup](../installation/setup.md#6-check-the-setup) lists, before a run finds them:
  - the App: registered, installed on the repository, with the permissions it needs;
  - secrets and variables: present and visible to the repository, and variables well formed;
  - workflow files: the template's version, one commit in both, that commit on Codeman's `main`;
  - the backend: the database, its rules, the service account's roles, the pool and its condition;
  - the providers that the settings use: a key that works, and credits left;
  - in a pool of organizations, what its members must share ([add an organization](../installation/pool.md#add-an-organization)): the same App, public and installed on each; the same `pool` list; every member's ID in the backend's condition; and the same commit of Codeman.
- Each problem says what is wrong, what it causes, and the section of the documentation that fixes it.

> [!NOTE]
> GitHub never returns a secret's value. `doctor` can tell that a secret exists, not that it is right. It says so, and points to the manual run that proves it.

**Done when** each cause of that table that can be seen from outside has a check with a passing and a failing test, and the others are listed in the documentation.

### 7. Build the app

The design is written, and [the base](../operator/mac-app.md) is built as [a development build](../operator/mac-app-build.md): the sandbox, the broker that lives with the app, its CLI, the signing, and [the window](../operator/mac-app.md#the-window) with its side menu, the Vault and Appearance screens, [Integrations](../operator/mac-app.md#the-integrations-screen) to read, and the commands that save images of the screens and [walk them with the accessibility on](../operator/mac-app-build.md#walk-the-app-with-the-accessibility-on). The rest is left: connecting the services, Log, CLI, the first-run flow, Touch ID, the import, and [the trials](../operator/mac-app-trials.md) that need a hand, the Apple account or an Apple silicon Mac.

First, write the approved design of [decision 19](#19-the-design-of-the-sandboxed-app) into [the security design](../operator/security.md) and the pages beside it, with its requirements and the trials still to do. No code of the app comes before that.

The maintainer made and unlocked a false vault in the real window, by keyboard alone. With VoiceOver on, the app crashed at the unlock: [the cause](../operator/mac-app.md#a-field-is-never-disabled) is corrected. How well VoiceOver reads the screens is not a priority now.

Then:

- Every form and confirmation is [a page](../operator/mac-app.md#a-page-for-one-thing), by [decision 21](#21-pages-instead-of-dialogs). Those of the Vault screen are done.
- Create `app/`, with the pinned Flutter, the App Sandbox, the themes and the side menu.
- Build Integrations (diagram and list), Vault, Log, CLI and Appearance. A block of Integrations opens a page, and the list is what the app shows first where the diagram does not fit. Then build the first-run flow that connects the services.
- The diagram works by keyboard and with a screen reader, and the list offers all it shows.
- The CLI screen runs Codeman's commands only, never a shell.
- A command walks the app's flows without a window, and saves an image of each screen: in both languages with the default theme, light and dark, and in Portuguese with each other theme. Whoever builds a screen looks at them, the agents included.
- As soon as the app unlocks the vault and shows Integrations, send a build to external testers through TestFlight, to learn early [what Apple's review says](../web/apple/app-review-guidelines.md). It uses the maintainer's Apple account, so it is asked for first.

**Done when** the maintainer has used it on their own organization, and the app's tests cover each screen with no problem, with problems, and with the vault locked.

### 8. Check, sign and release

- Add a CI job that analyzes and tests the app, and tests the core on macOS and Linux. It changes CI, so its pull request asks for approval, with the cost of macOS runners.
- Build one app for Intel and Apple silicon, its Node.js included.
- Sign the first releases and send them to App Store Connect from the maintainer's Mac, so the signing key does not go to CI.
- Show the licenses of what the app includes, which no screen does yet.
- Prepare what the store asks for: the description, the screenshots, the privacy answers, the use of encryption, and a demonstration account or mode for the reviewer, who has no Codeman of their own.
- Updates come from the store, so the app has no notice of its own about them.
- If App Review refuses the app and the reason cannot be corrected, record it here and ask the maintainer before using the fallback: the same app, signed with a Developer ID, [notarized](../web/apple/notarizing-macos-software-before-distribution.md) and published with its SHA-256.

**Done when** the app is in the Mac App Store and opens on another Mac, and the steps of a release are in `docs/operator/`.

### 9. Document and review

- Add an "Operate from your computer" section to `docs/README.md`, with pages for installing, connecting, `doctor` and security. Mention it in the README and in Installation.
- Check that [Dependencies](../development/dependencies.md) and the [glossary](../glossary.md), which have the app's since step 7, are complete.
- Review the security of the whole change against `docs/operator/security.md`.

**Done when** the maintainer has the review's findings and none is open.

## Later deliveries

Each gets its own plan, and its own decisions.

| Delivery | What it adds | Already known |
| --- | --- | --- |
| 2. Agents | The MCP server; off, ask or on for each tool and agent; the Agents screen | Only safe reads are on at first. Text from issues and logs is marked as untrusted |
| 3. Fixes, setup and upgrades | The full guided setup; fixes for what `doctor` finds; upgrades by pull request; the Versions and Spend screens | Each entry of Upgrading needs a form that a program can read. Changes to a repository always go through a pull request. Encrypting secrets needs `libsodium-wrappers` or code of our own |
| 4. More platforms | The app on Windows and Linux; the phone companion, to approve requests and follow runs | [Signing on Windows](../web/microsoft/code-signing-options-for-windows-app-developers.md) is free through the Store as MSIX; outside it, it has a cost and depends on the country. How a phone reaches the computer is not designed |
| 5. Local execution | The agent's job on the person's machine first, then a whole run; the Execution screen | On the Mac, a Linux virtual machine [works in the sandbox](#the-app-sandbox); it needs a kernel of our own, and its license met. A build with it goes to TestFlight's review before the rest is built. [Another runtime](../development/platforms.md#adding-a-runtime) needs a new security review. A runner of one's own is not for public repositories ([GitHub](../web/github/secure-use-reference.md)) |

To keep delivery 5 possible, the core refers to runs through the existing `Runtime` and `Platform` interfaces, and never assumes that a run is on GitHub Actions.

## Out of scope

- Any change to a service, other than creating the operator's own access in step 4.
- Any change to how Codeman's jobs run or to the secrets they use.
- The deliveries 2 to 5.
- Protection against an attacker who already controls the user's session.
- Sharing one vault between people or computers.
