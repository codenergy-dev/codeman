# The Mac app

The [Mac app](../glossary.md#mac-app) is the [operator](../glossary.md#operator) in a window, and will come from the Mac App Store. The store requires the [App Sandbox](../web/apple/app-sandbox.md), so where things are, how the CLI works and how the broker ends differ from a clone. This page describes those differences.

> [!IMPORTANT]
> **A first part is built,** as [a development build](mac-app-build.md): the places, the app's broker and child process, the CLI and the entitlements, and in the window [the shell](#the-window), the Vault and Appearance screens, and [the Integrations screen](#the-integrations-screen), which only reads.
>
> **Not built yet:** connecting the services from the app, the Log and CLI screens, the first start, Touch ID and the import. No release exists, so do not put a real credential in the app. The plan's [step 7](../plans/2026-12-29-operate-codeman-from-an-app-and-a-cli.md#7-build-the-app) builds them, by [the approved design](../plans/2026-12-29-operate-codeman-from-an-app-and-a-cli.md#19-the-design-of-the-sandboxed-app). What it relies on and nobody has proven yet is in [the trials](mac-app-trials.md).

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

## The window

| Screen | What it does | Built |
| --- | --- | --- |
| Integrations | [Shows how everything is set up](#the-integrations-screen), and what to fix. It will also connect the services | Reads only |
| Vault | Creates, unlocks and locks the vault, changes its password, and [sets it aside](vault.md#corruption) | Yes |
| Log | Shows [the log](results.md#the-log) | No |
| CLI | Runs Codeman's commands, and shows [the line for a terminal](#the-cli-of-the-app) | No |
| Appearance | Chooses the colors, light or dark, the size of the text and the language | Yes |

- **A screen that is not built** is in the menu of a development build only, and says so. A release has only the screens that work.
- **The side menu** is in every screen, with the vault's state at its foot. While the vault is unlocked, it shows until when, and a button to lock it. [A page](#a-page-for-one-thing) has no menu, and shows both at its top.
- **Nothing asks by itself.** Even the first vault starts with a button. Each form for a password opens after the person presses one, and does not come back by itself after the vault locks.
- **Without a mouse.** Tab reaches everything, with a ring around what has the focus. In a page, Escape cancels, and Page Up and Page Down move the text. The app gives each control, title and notice its name, role and state. [VoiceOver does not say all of them](#a-field-is-never-disabled).
- **The focus** goes to the first control in sight of the screen when the one that had it goes away, as a button that did its work. By itself, Flutter would give it back to an item of the menu.
- **Contrast.** Each theme has at least the contrast of WCAG's level AA in both modes, and High contrast has that of AAA. No color tells anything alone. A test computes it.
- **The size of the text** is chosen in the app, up to 140%, since macOS gives Flutter none.

The choices of the Appearance screen, and the one between [diagram and list](#diagram-and-list), are one line of text in the app's preferences, in its container, with nothing else. A value that the app does not know counts as no choice.

### The Integrations screen

It answers one question first: is everything right, and if not, what is the first thing to do? It shows the report of [`codeman doctor`](doctor.md), from the same code and with the same words, and changes nothing.

From the top:

1. **The answer:** how many things there are to fix, or that no problem was found. Under it are the warnings, the checks without an answer, and the services that are not connected. Beside it are the time of the check, and a button to check again.
2. **Start here:** the first problem, with a button to its page. What everything depends on comes before what one repository has, and problems come before warnings.
3. **The whole setup,** as a diagram or as a list.

#### When it checks

Only after the person presses a button, as [nothing asks by itself](#the-window). The check calls the services with the vault's credentials, and may take minutes.

| State | What the screen shows |
| --- | --- |
| No vault, or one that cannot be used | A button to the Vault screen |
| Locked, with no result | A button that opens [the page of an unlock](#a-confirmation) |
| Locked, with a result | The result, that the vault is locked, and that this is what was read then. **Check again** opens the page of an unlock, and checks once the person confirms it |
| Unlocked, and not checked | What a check does, and a button to start it |
| Checking | The repository that is being read, and a button to stop. An earlier result stays in sight, with its time |
| Checked | The result, with what could not be told |
| Nothing connected | That there is nothing to check yet |
| It did not work | Why, a button to try again, and the earlier result if there was one |
| Stopped by the person | What was there before the check |

- **Another screen** does not stop a check, nor lose its result.
- **A check that did not end** gives no result, since a part of one could be taken for the whole. When the vault locks meanwhile, the check ends, and the screen says why.

#### The result of a check

It stays when the vault locks, on the screen and in an open page of a unit, since fixing things takes longer than the vault stays open. The time of the check is always beside it, with the day once it is not today's.

- **What stays in memory** is what the screen shows: names, counts, commits, the codes of the checks and the command that removes a key. No credential, and [no value that a check read](doctor.md#operations).
- **It is only in the window's memory,** and never in a file.
- **It goes,** and its pages close, when the app quits, when the vault is set aside, missing, another one or cannot be used, and when a newer result takes its place. A page that is open keeps the result that it shows until the person leaves it.

#### What is in it

One block for each service that Codeman uses, with these units. Each check of `doctor` belongs to one unit:

| Block | Unit | Checks |
| --- | --- | --- |
| GitHub | Each repository, or a group of them | `workflow.*`, `settings.repository`, `settings.model` |
| | Codeman's App | `app.*` |
| | Secrets and variables | `secrets.*`, `variables.*`, `credentials.plan` |
| | Organization settings | `settings.organization`, `settings.pool` |
| | Pool of organizations, when one is declared | `pool.*` |
| | Operator's access | `github.*` |
| Google Cloud | Identity provider | `backend.provider`, `backend.condition` |
| | Service account | `backend.role`, `backend.impersonation` |
| | Firestore | `backend.database`, `backend.rules` |
| | Operator's keys | `google.keys` |
| OpenRouter, Runpod, Salad | Account | `provider.*` |

- **Its state** is that of its worst check: problem, warning, cannot tell, then good. Each has an icon, words and a color. "Cannot tell" never looks good, and is common: some checks [can never tell](doctor.md#what-cannot-be-seen).
- **The same finding** in many repositories is one thing to fix, with the places where it is.
- **A service that is not connected** is one unit, which says so.
- **With more than one organization,** a unit joins them, and each finding says where it is.

**Repositories** are shown one by one only when their own files or settings need something, up to 3. The rest are in groups, except where a group would have only one:

| Group | What it has |
| --- | --- |
| More with a problem | What passes the first 3 |
| Waiting for another fix | Their own files are right, but a secret or another shared part that they need is not |
| Without an answer | Something in their files could not be told |
| Up to date | Their files and settings are right |
| Without Codeman | They have none of its files, which is no problem |
| Not read | The check [reached a limit](doctor.md#limits), or could not read them |

#### Diagram and list

Both have the same units, states and links. The person chooses, and the app keeps the choice.

- **The diagram** draws a line from each unit to what it depends on. It needs 748 points beside the menu, which the window has as it first opens, and more with larger text.
- **Without a choice,** the app shows the diagram where it fits, and the list elsewhere, as in the smallest window. A diagram that was chosen and does not fit scrolls sideways.
- **The list** can also show every repository on a line of its own.
- **Highlight** changes what stands out: the problems, the path of a run, in numbered steps, or what holds a credential. In the list, these come first, in the same order.
- **By keyboard,** Tab and the arrows go from unit to unit, and Enter opens one. The lines of the unit with the focus stand out. A screen reader gets each unit with its state and what it depends on, block by block.

#### The page of a unit

A unit opens [a page](#a-page-for-one-thing), and not an area beside the diagram: that would leave less room for both, and would not fit the smallest window. The page says:

1. what the unit is, and its state;
2. each problem and warning: what was found, where, what it causes, and how to fix it;
3. what could not be told, joined by the reason;
4. which checks are good, by name;
5. what it depends on, and what depends on it, with buttons to those pages.

It asks for nothing, so it has the arrow and no Cancel. Escape goes back too. Under its state is the time of the check, and that the vault is locked, once it is.

**A fix** is the address of a page of this documentation. The app shows it as text, with a button to copy it, and opens no browser. For a key to remove at Google, it also gives [the command](credentials.md#removing-a-key) to copy whole, and where to read its script.

**Text from the services,** such as the names of organizations and repositories, comes [marked and cleaned](results.md#untrusted-text) by the broker. The window shows it as plain text, with codes in the place of any character that nobody sees, and never as an address or a command.

### A page for one thing

Each form and each confirmation takes the whole window, so the person has one thing to read and answer. Nothing in the app opens over something else.

| Part | What is there |
| --- | --- |
| The top | An arrow to go back, and "Step 1 of 2" when the flow has more than one page. While the vault is unlocked, until when, and a button to lock it |
| The middle | A title, what will change and where, and the fields |
| The end | Short notices, such as a wrong password, then the main button, with Cancel beside it |

| What the person does | In the first page, or the only one | In a later page |
| --- | --- | --- |
| Arrow | Leaves the flow | Goes to the page before, with its password fields empty |
| Cancel, or Escape | Leaves the flow | Leaves the flow |

- **Leaving a confirmation,** in any of these ways, also cancels its request in the core. While the core checks a password, none of them works.
- **When the vault changes,** a page that needs it as it was closes, with the rest of its flow, and the screen says why. Locking it from the page does the same.
- **At the end,** the person is back on the screen, which says what was done.
- **Where not everything fits,** the title, the buttons and the notices stay in sight, and the rest scrolls. The page opens at the top of its text.

To make another one:

1. Build it with `FlowPage`, of `app/lib/page.dart`, and open it with `openPage`. They keep the rules above, and one press opens or closes one page.
2. Write in it what will change, and where: the screen before is out of sight. For an operation that needs a proof, use `confirmed` instead, which writes only what the request says.
3. Give it the state of the vault that it needs, and its step when there are more.
4. Put its only field in `foot`, which stays in sight. Several fields go in `children`, with the text.
5. Add it to [the images](mac-app-build.md#see-the-screens), and look at them.

Pages change with no movement, so there is none to turn off for Reduce Motion. Tests fail when something of the app opens over a page, or opens one in another way.

### A confirmation

The window [shows what the person confirms](security.md#what-the-person-sees) from the bytes of the request, and never from what it asked for:

1. The person presses a button, and the window asks the child process for that operation.
2. The child asks the broker, compares the request with what it asked, and gives the window its bytes.
3. The window reads the same bytes with its own reader, compares them again, and shows them. If anything differs, it asks for nothing, and says so.
4. The person types the password. The window sends it with the bytes that it showed.
5. The child refuses when they are not, byte for byte, the ones of the broker. It then makes the proof over the broker's.

- **A wrong password** spends the request, so a new one comes, and is read and compared again. After [several in a row](broker.md#wrong-proofs), the main button shows how many seconds are left.
- **After 2 minutes** the request is gone. The window drops what was typed, and offers to ask again.
- **When the vault locks meanwhile,** the confirmation closes, and says why.
- **A new password's keys** are made by the child, so the window cannot compare their digests. It compares their names and form, and the child compares the rest.

### A field is never disabled

While the app waits for an answer, a field looks faded and takes no typing, but the system still sees it as a field in use.

- **Why.** With VoiceOver on, or another program that uses the system's accessibility, Flutter 3.50.4 crashes when the text of a field changes at the moment that the field becomes disabled or read-only. The app clears the password at that moment. Flutter takes the field for one that can be edited, in `AccessibilityBridgeMac.mm`, when it no longer is.
- **How it is kept.** A test fails if a field of the app can be disabled or read-only, or takes typing while it waits. No test of Flutter's runs the part that crashes, so [a walk of the real window](mac-app-build.md#walk-the-app-with-the-accessibility-on) goes through every page with the system's accessibility on.

Flutter's text fields on macOS do not give the system their labels either. So VoiceOver says that it is on a text field, and not which one. The app cannot correct that.

### Where the password goes

The child process turns the password into keys, as [the CLI does](security.md#from-the-password). The window cannot: Dart and macOS have no Argon2id, and a second implementation of the vault's cryptography would be one more to trust.

| Where | What it does with the password | How long it stays |
| --- | --- | --- |
| The field in the window | Hides it, without suggestions or corrections | Until it is sent, given up, or 2 minutes old |
| The line to the child | Passes through the native side, which does not look at it | Dart and the child each erase their copy of its bytes once it is used |
| The child | Makes the keys, and the proof | The keys of a new password stay while the person confirms the change. No other key is kept |

It never goes in the log, an error, an argument, an environment variable or a file, and the broker never gets it.

> [!WARNING]
> **A string cannot be erased,** neither in Dart nor in JavaScript. The field, the line and the child each make strings of the password, and the system's own text input may make more. Codeman only drops them: they stay in the memory of the app or of its child until the memory is used again, or until the app quits. A program that can read that memory [is not stopped](security.md#what-is-not-covered) anyway.

Touch ID will avoid this, since then there is no password.

### What the core says in each language

The app speaks English and Portuguese of Brazil: the system's language at first, or the one that the person chooses. Its own texts are in `app/lib/words.dart`. What the core also says is in [the shared file](security.md#the-sentences-and-the-examples), so that both use the same words:

| What comes from the core | How the app shows it |
| --- | --- |
| The operation, its arguments and facts, in a request | By the operation's sentence, in the shared file |
| Why something failed, or why the vault cannot be used: a `code` and a text in English | By the code, in `problems` of the shared file |
| The core's text, when it says more than the code, such as which directory | Under the translation, marked as a detail in English |
| A code that has no words | "It did not work", with the core's text as a detail |
| What a check found: its ID, a code and values | By [the catalogue of `doctor`](doctor.md#operations), `src/operator/doctor/catalogue.json`, which has every check, cause and reason in both languages |

`src/operator/app/problems.ts` lists the codes that may reach the window. A test compares the list with the shared file, so no code is left without words in a language. Another does the same for each text of the catalogue, and for the names between braces in it.

For the next screens:

- **Facts and results that Codeman writes** and are always the same go in the `values` of their pair, in the shared file, with the English text as the name. The app then shows the translation, and the English when there is none.
- **Advice** has a `code` already, so it is translated as the problems are.
- **What a service or a person wrote,** such as an account's name, is shown as it is.

## Where things are

| What | Where |
| --- | --- |
| `vault.json` and `log/` | `~/Library/Containers/<the app's ID>/Data/Library/Application Support/Codeman/` |
| `run/broker.sock` | `~/Library/Group Containers/<team's ID>.codeman/run/` |

This is a release. [A development build](mac-app-build.md#what-a-development-build-does-differently) has no group, so its socket is in its container.

- **Apart,** so that the sandbox of the CLI reaches the broker, and neither the vault's file nor the log.
- **The group's name** starts with the identifier of the team that signs the app. Such a group [needs no registration, and gives no access to the keychain](../web/apple/accessing-app-group-containers-in-your-existing-macos-app.md).
- **At the root of the group's container,** since [a socket's path](broker.md#the-socket) has at most 103 bytes. This leaves 36 for the user's short name. With a longer one, the broker does not start, and the window says why.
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
- It has an identifier of its own, in an `Info.plist` inside the file. So the system gives it a container that is not the app's. In [a trial](#what-the-trials-of-the-base-showed), it could not list the app's.

While the vault locks, one broker ends and another starts. So the CLI looks for a broker for 3 seconds before it says that the app is closed.

## The life of the broker

Nothing may [keep running after the person quits](../web/apple/app-review-guidelines.md) the app. So its broker is not detached, as [a clone's](broker.md#starting) is:

- **Starting.** The app starts its Node.js child, and the child starts the broker, each with a pipe as its standard input. The app's CLI never starts one.
- **The app ends,** also by a crash or by force. The pipes close, and the broker [locks and ends](broker.md#when-it-locks), with the reason `app` in the log.
- **The person quits.** The app closes the same pipe, and [delays its own end](../web/apple/applicationshouldterminate.md) until its child and the broker are gone. After 14 seconds, it ends the child by force. Closing the last window quits the app, so no vault stays open without a window.
- **The Mac sleeps.** The app [asks for the lock](broker.md#sleep), and holds the sleep until it is done, for up to 20 seconds.
- **The vault locks for another reason.** The child starts a new broker, locked. So a caller can tell "locked" from "the app is closed".
- **Nobody connects.** The broker stays, unlike [a clone's](broker.md#life), since the app keeps it.
- **Another copy of the app** finds the first one's broker, and its window says that another copy is open. It does not use that broker.
- **The app is closed.** The CLI fails with `needs-person`, and says to open the app. It does not open it, so that an agent cannot bring it up through Codeman.

### The app's child process

The child is the app's Node.js with Codeman's core. The app starts it with an empty environment, and the two exchange JSON lines, in [the broker's form](broker.md#messages), over its standard input and output:

| From | Line | Means |
| --- | --- | --- |
| The app | `{"v":1,"id":"w1","op":"vault.unlock","args":{}}` | One operation of the table below |
| The child | `{"v":1,"id":"w1","result":{}}` | It is done |
| The child | `{"v":1,"id":"w1","request":"…"}` | It needs a proof. These are the bytes to show, in base64url |
| The child | `{"v":1,"id":"w1","error":{"code":"…","message":"…"}}` | It was not done. After wrong passwords, `wait` has the seconds before another is looked at |
| The child | `{"v":1,"id":"w1","progress":{…}}` | How far a check went. The answer comes later |
| The child | `{"v":1,"state":{"state":"locked","vault":"…"}}` | What the window shows. It comes again at each change |

| Operation | Arguments | What it does |
| --- | --- | --- |
| `vault.lock` | None | Locks. Once the answer comes, the broker that had the vault open is gone. It waits for no other operation |
| `vault.create` | `password`, `accepts-short` | Makes the vault, which stays locked |
| `vault.unlock` | None | Asks for a proof |
| `vault.change-password` | `password`, `accepts-short` | Asks for a proof, from the current password |
| `vault.reset` | None | Moves the file aside, and gives its `path`. The person typed a word in the window |
| `confirm` | `request`, `password` | Answers the request that waits, whose bytes must be the ones given |
| `again` | None | Gives a new request for the same thing, after one that was spent |
| `cancel` | None | Forgets the request that waits |
| `doctor.check` | None | Makes [a run of `doctor`](#a-check) over every organization |
| `doctor.stop` | None | Ends that run. Its answer is then the error `stopped` |

- **One thing at a time.** At most one request waits for the person, and another operation that needs a proof takes its place.
- **A short password** is refused with `short-password` until `accepts-short` is true, which the window sends only after [the warning](vault.md#encouraging-a-long-password).
- **The states** are `starting`, `missing`, `locked`, `unlocked`, `unusable` for a file that cannot be used, and `failed` when no broker runs. The last two have a `code` and a `problem`, a text in English. `unlocked` has `locks-at`, the time of [the broker's `status`](broker.md#what-status-gives).
- **How the child knows.** The broker writes an empty line on its standard output once it listens, at each accepted proof, and at each write of the vault's file. The child then asks it for `status`, as any caller.
- **Neither runs alone.** The child and the broker end as they start when their standard input is not a pipe or a socket.

#### A check

`doctor.check` runs [the code of `codeman doctor`](doctor.md#operations) in the child, on a connection of its own, and only with its safe reads. The window gets no credential, and no value that a check read.

- **While it runs,** the child tells each repository before it is read: `{"organization":{"untrusted":"acme-corp"},"repository":3,"of":40}`.
- **The result** has `checked`, the time when it ended, and `report`: the findings of `codeman doctor --json`, without their sentences. The window has those in both languages. The names from the services keep [their mark](results.md#untrusted-text).
- **It waits for nothing, and nothing waits for it:** the person can unlock, lock or change the password meanwhile. Another check at the same time is refused with `busy`.
- **When the vault locks,** the answer is the error `locked`, without what was read until then.
- **Its limits** are [those of `doctor`](doctor.md#limits): 10 minutes and 100 repositories. An answer has at most 4 MiB, and a larger one is an error. One of 100 repositories has about 0.3 MiB.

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

### What the trials of the base showed

`node scripts/try-app.ts` tried [the development build](mac-app-build.md#try-it) on 2026-12-30, on an Intel Mac with macOS 15.8 and Node.js 24.24.0. The vault was open in each of the first four:

| Trial | Result |
| --- | --- |
| Quit | No process after 0.1 second. The log has `app` |
| Closing the last window, by hand | The app quit, and none of its processes was left |
| A crash, by `SIGABRT` | The same |
| `kill -9` of the app | No process after 0.2 second. The log has `app` |
| `kill -9` of the child alone | Its broker locked, with `app`. The window stayed, and Quit worked |
| Through the app's child: a vault made, a wrong password, an unlock, and a new password | Each answer was the expected one. An unlock took 0.7 second. The log has no password |
| 10 times `kill -9`, of the app or of the broker, during 242 writes | The vault opened each time, with every write that was answered |
| The CLI, also through a link | It read, locked the vault, and refused the rest with the screen's name. With the app closed, it started nothing |
| `NODE_OPTIONS`, `DYLD_INSERT_LIBRARIES`, and options of Node.js given to the CLI's entry | None had an effect |
| The app's Node.js started from a shell | It ended as it started, by `SIGILL` |
| The CLI's entry, looking at the app's container | It has one of its own, and could not list the app's |
| Node.js as one file for both processors | The signature is valid, and each part has its own entitlements. Only the Intel part ran |

A program outside the sandbox connected to the socket and made the false vault, without any question from the system. So [the containers' protection](#the-containers-protection-is-not-counted-on) again showed nothing for an app signed by nobody.
