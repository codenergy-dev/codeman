# Requirements of the operator's security

The checkable form of [the operator's security](security.md) and the pages beside it. Each test names the requirement it covers, such as `V-3`, and each requirement has a test or a check in the step of the [plan](../plans/2026-12-29-operate-codeman-from-an-app-and-a-cli.md#steps) it names.

- An ID is never used again for something else. A requirement that is dropped stays, marked as dropped, with the reason.
- What names the app is only [partly built](mac-app.md): [step 7](../plans/2026-12-29-operate-codeman-from-an-app-and-a-cli.md#7-build-the-app) of the plan builds the rest. For the app, tests or trials cover B-7, B-9, B-14, B-17 to B-20, T-11, V-8 and V-15, and B-16 without the sleep. For what it asks and shows in the Vault screen, they cover P-13 and P-14 in TypeScript and Dart, T-1 to T-5, T-8, T-9, T-10, T-12 and V-13. For what the Integrations screen shows, they cover D-2 and T-9. What names Touch ID waits for it.
- A check marked "by hand" cannot be automated on CI. The step that builds it records its result.

## Operations and classes

| ID | Requirement | Step |
| --- | --- | --- |
| O-1 | The broker does not start if an operation lacks a class, a form for its arguments or its returned fields | 3 |
| O-2 | A safe read is refused while the vault is locked, except `status` and `log` | 3 |
| O-3 | A sensitive read, a write or an operation that costs money never runs without an accepted proof. The only exceptions are those of [operations on the vault](security.md#operations-on-the-vault) | 3 |
| O-4 | No operation is declared to return a secret, and none takes a URL, a header or a query for a service | 3, 4 |
| O-5 | An argument that is unknown, of the wrong type or longer than its limit is refused before any proof is asked | 3 |
| O-6 | `vault.create` is refused when a vault exists. `vault.reset` renames the file, and never deletes or overwrites it | 3 |

## Proofs

| ID | Requirement | Step |
| --- | --- | --- |
| P-1 | A proof for one operation is refused for another | 3 |
| P-2 | A proof is refused when any byte of the request differs: an argument, a fact, the vault's ID, the number or the expiry | 3 |
| P-3 | A request is spent by the first answer to it, right or wrong. Two answers sent at once run the operation at most once | 3 |
| P-4 | A proof is refused more than two minutes after its request, by the broker's clock | 3 |
| P-5 | A request can be answered only on its own connection, and ends with it | 3 |
| P-6 | Locking, a new password or a replaced credential drops every waiting request | 3 |
| P-7 | The broker runs the arguments it kept. A confirmation that carries an operation, arguments or the request's bytes is refused | 3 |
| P-8 | A fact that changed since the request makes the broker refuse | 3 |
| P-9 | A proof made with the password's or the Touch ID key's proof key is accepted, and one made with a wrap key is not | 3 |
| P-10 | Changing the password and adding Touch ID refuse a proof from Touch ID | 3 |
| P-11 | The Touch ID item is readable by the signed app after Touch ID, and by no other program, the app's own Node.js running another script and the entry of its CLI included | 1 and 7, by hand |
| P-12 | Two proofs in a row ask for Touch ID twice | 7, by hand |
| P-13 | An interface computes the proof over the bytes it received. No code of the CLI or the app writes a request | 6, 7 |
| P-14 | An interface refuses a request that is not UTF-8, not a list of pairs of strings, or whose names are not exactly the operation's, each once and in order. The same examples test TypeScript, Dart and Swift | 6, 7 |
| P-15 | A request holds a secret argument only as its length and SHA-256, and changing the value makes the proof fail | 3 |
| P-16 | An argument that is not well-formed Unicode is refused before any request is written | 3 |
| P-17 | An unlock and an operation need a proof each. The keys derived for one are not kept for the other | 6 |

## What the person sees

| ID | Requirement | Step |
| --- | --- | --- |
| T-1 | Every operation that needs a proof has a sentence that names each argument and fact, in each language. The only arguments left out are those declared as technical | 6, 7 |
| T-2 | An operation without a sentence cannot be confirmed | 6, 7 |
| T-3 | Control characters, line breaks, direction marks and characters without width are shown as codes | 6, 7 |
| T-4 | A secret argument is shown only as hidden, with the length the request gives. Its digest is not shown | 6, 7 |
| T-5 | Neither the CLI nor the app asks for the password or Touch ID when the request's operation or arguments differ from those it sent, a secret's length or digest and the technical arguments included | 6, 7 |
| T-6 | The CLI of a clone reads a password or a credential only from `/dev/tty`, with the echo off, and discards earlier input. Without a terminal it fails with `needs-person` | 6 |
| T-7 | No option, argument, environment variable or file of the CLI takes a password or a credential | 6 |
| T-8 | The text of an unlock says that every program of the user may make safe reads until it locks | 6, 7 |
| T-9 | The app asks for the password or Touch ID only after the person presses a button in its window for that operation. Opening the app, bringing it to the front or a message from the broker never does | 7 |
| T-10 | The app declares no URL scheme, document type, service or scripting | 7 |
| T-11 | The CLI of the app never asks for a password or a credential. What needs a proof fails with `needs-person`, and names the screen of the app. It waits for an unlock only at a terminal, and at most 2 minutes | 7 |
| T-12 | While the vault is unlocked, every screen of the app shows until when, and a way to lock it | 7 |

## The vault

| ID | Requirement | Step |
| --- | --- | --- |
| V-1 | The file holds no credential, service name or proof key in the clear | 3 |
| V-2 | Changing any byte of the file, or adding, removing or swapping an entry, makes it fail to open | 3 |
| V-3 | An unknown format, version, field or method, a short tag, or Argon2id parameters out of bounds are refused before any key is derived | 3 |
| V-4 | Each write uses a new nonce and the next generation. A new password or Touch ID key uses a new salt or key | 3 |
| V-5 | A write stopped at any point leaves the old file or the new one, whole | 3 |
| V-6 | A write is refused, and the vault locks, when the file on disk has another vault ID or generation | 3 |
| V-7 | After a change of password, the old password with an old file does not open the new one, and the Touch ID entry is gone | 3 |
| V-8 | The file and its directories have the modes of [the table](vault.md#where-it-is), in [the places of the app](mac-app.md#where-things-are) too. A symbolic link, another owner or a wider mode is refused | 3, 7 |
| V-9 | `HOME` and `XDG_DATA_HOME` do not change where the vault is. The app and its CLI start nothing when the system gives another path for the group than the core computes | 3, 7 |
| V-10 | A password under 8 characters, or that breaks one of [the rules](vault.md#the-password), is refused. The same password in another Unicode form opens the vault | 3 |
| V-11 | A file that does not open is never overwritten | 3 |
| V-12 | An unlock with a lower generation than the log's last warns | 3 |
| V-13 | A new password of 8 to 14 characters is accepted only after [the warning](vault.md#encouraging-a-long-password), in the CLI and in the app | 6, 7 |
| V-14 | The CLI of the app cannot open the vault's file or the log | 7, by hand |
| V-15 | The CLI of a clone never opens the app's places. The app and its CLI never open the clone's, except the file the person chooses to import | 7 |
| V-16 | `vault.import` is refused when a vault exists. It writes a new ID, salt and data key, leaves no copy, and never changes the original | 7 |

## The broker

| ID | Requirement | Step |
| --- | --- | --- |
| B-1 | Two brokers started at once end as one, and neither overwrites the other's file | 3 |
| B-2 | The socket is `0600` in a directory `0700`. The broker does not listen when the directory fails its check | 3 |
| B-3 | A line that is too long, not UTF-8, not JSON or unfinished closes its connection. The broker keeps serving the others | 3 |
| B-4 | A message with an unknown version or field is refused, `__proto__` included | 3 |
| B-5 | The vault locks 15 minutes after the last accepted proof, however many safe reads arrive | 3 |
| B-6 | The vault locks before answering anything, after a gap of 30 seconds in the broker's beat | 3 |
| B-7 | Locking ends the process, and cancels what runs, except a sign-in renewal or a write under way. The end of the app locks its broker, with the reason `app` | 3, 7 |
| B-8 | From the fifth wrong proof in a row, attempts are refused for a growing time, over any connection, and a right one ends the count | 3 |
| B-9 | The broker ends before listening when its environment has a variable of [the table](broker.md#environment), or its command line an unexpected option. The app's also ends when its standard input is not a pipe | 3, 7 |
| B-10 | `SIGUSR1` does not open the inspector, and the broker cannot start a program, a worker or an addon | 3 |
| B-11 | A certificate that only an environment variable or the system trusts is refused. No request goes through a proxy | 3 |
| B-12 | A credential is sent only over HTTPS to its own service's hosts. A redirect fails the call | 4 |
| B-13 | An uncaught error leaves no message, stack, report or core dump | 3 |
| B-14 | Each program inside the app has the hardened runtime, and exactly the entitlements of [the table](mac-app.md#the-entitlements). So its Node.js has no `get-task-allow`, no entitlement for environment variables or unsigned libraries, and none for the keychain | 7, 8 |
| B-15 | The CLI of a clone does not ask for a password when it finds a variable of the table | 6 |
| B-16 | The Mac app locks the vault before the Mac sleeps, and when it quits, crashes or is killed | 7, by hand |
| B-17 | At most 15 seconds after the app quits, crashes or is killed, none of its processes runs | 7 |
| B-18 | Only the app starts its broker. The CLI of the app starts none | 7 |
| B-19 | The app's Node.js does not run when it is started outside a sandbox. The entry of the app's CLI lets its caller choose no script, option or variable of Node.js | 7, 8 |
| B-20 | The path of the app's socket fits a short name of 36 bytes. A longer one is refused with a message | 7 |

## What operations return

| ID | Requirement | Step |
| --- | --- | --- |
| R-1 | A field that no operation declared never leaves the broker, at any depth | 5 |
| R-2 | Every sensitive field of the table comes out as `[hidden]`, and the table names its page in `docs/web/` | 5 |
| R-3 | A value of the vault planted in any string, field name or error comes out replaced, in each form of [the list](results.md#what-is-looked-for) | 3, 5 |
| R-4 | A piece of 16 characters, and a value broken over lines, are replaced too | 5 |
| R-5 | Tokens obtained since the unlock are replaced, those already renewed included | 5 |
| R-6 | Each known format is replaced, even when the vault does not hold the value | 5 |
| R-7 | Ordinary answers of each service, recorded without credentials, come out unchanged by layers 3 and 4 | 5 |
| R-8 | An error in a layer fails the operation, and returns nothing of the answer | 5 |
| R-9 | Text that Codeman did not write is marked as untrusted, cleaned and limited | 5 |

## Doctor

| ID | Requirement | Step |
| --- | --- | --- |
| D-1 | Every check and every answer of the catalogue has a case that gives it, and [the page](doctor.md#the-checks) lists the same checks | 6 |
| D-2 | A check that was not read, or shows nothing certain, says "cannot tell" and why. It is never good, even when the vault locks in the middle | 6 |
| D-3 | A service that is not connected changes no answer of the other checks | 6 |
| D-4 | A list that was cut, and what a run had no time for, is said with its count or its names | 6 |
| D-5 | No value that `doctor` reads leaves the broker: neither a variable, a setting, a condition nor a balance | 6 |
| D-6 | `doctor` only reads: each call is a `GET`, except the one of the project's policy | 6 |
| D-7 | Its operations read only the organizations and repositories that GitHub listed to this sign-in | 6 |
| D-8 | The scopes of `doctor` are in no other token, and the token of Codeman's jobs keeps its own | 6 |
| D-9 | While Google accepts a key that this vault gave up, `doctor` warns and gives the command that removes it. Any other key is only counted. It asks for no more permission | 6 |

## The log

| ID | Requirement | Step |
| --- | --- | --- |
| L-1 | Every call leaves a line, refused and wrong ones included. What repeats without a proof may share one, with a count, so it cannot push the rest out | 3 |
| L-2 | No line holds a returned value, a secret argument, a password, a proof or a service's error text | 3, 5 |
| L-3 | Files are `0600`, move on at 5 MiB, and never take more than 25 MiB | 3 |
| L-4 | When the log cannot be written, only `status` and `vault.lock` work | 3 |

## Credentials

| ID | Requirement | Step |
| --- | --- | --- |
| C-1 | The App's private key and webhook secret are never written, logged or returned | 4 |
| C-2 | The sign-in's listener is only on `127.0.0.1`, at one of the fixed ports. It refuses another path, `Host` or `state`, a second return, and any return after 10 minutes | 4 |
| C-3 | The new refresh token is in the vault's file before the new access token is used | 4 |
| C-4 | The Google key is made by the broker. Only its public half leaves, in the command for Cloud Shell | 4 |
| C-5 | The script creates nothing in the jobs' Workload Identity pool, and changes nothing of it | 4 |
| C-6 | A token the vault signs lasts 5 minutes, for one audience | 4 |
| C-7 | OpenRouter's and Salad's operations are reads: each uses only `GET`, which a test checks | 4 |
| C-8 | Disconnecting deletes the credential from the file, and says what to revoke at the service | 4 |
| C-9 | The manifest registers exactly the addresses the code lists. The sign-in names the one it listens on in `redirect_uri` | 4 |
| C-10 | A port that is taken makes the broker try the next. With none free, the sign-in fails before the browser opens, and says which ports were tried | 4 |
| C-11 | The broker listens before it gives the address to open. The PKCE verifier and the client secret are in no address, answer or log | 4 |
| C-12 | A registration that does not end tells the person to delete the App on GitHub | 4 |
| C-13 | GitHub accepts the loopback addresses, a new App has wildcard matching off, and a manifest's code works only once | 1, by hand |
| C-14 | The broker sends Salad at most 20 requests a minute. Connecting Salad warns not to change the key, and disconnecting or replacing it says what [a shared key](credentials.md#sharing-the-jobs-user) also stops | 4 |
| C-15 | A command of the vault for Cloud Shell removes only keys that this vault held, by their IDs, in the project where they are. It says which, asks first, and changes nothing else. The vault gets no permission to change anything in Google | 4 |
| C-16 | Replacing the Google key adds the new one first, and removes the earlier one last, once the person says that the new one is in use. A person who stops at any point before that keeps a key that works | 4 |
| C-17 | Removing the last key deletes neither the provider nor the pool, and a later connection works | 4 |
| C-18 | The vault remembers only the public IDs of the Google keys that it gave up. With nothing else, it counts as holding nothing of Google. A vault from before opens unchanged | 4 |
