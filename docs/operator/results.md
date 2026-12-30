# What operations return

This page describes how the [broker](broker.md) keeps credentials out of what an [operation](../glossary.md#operation) returns, how it handles text that others wrote, and what the log keeps. The classes of operations are in [the operator's security](security.md#classes).

> [!IMPORTANT]
> The layers below make a leak unlikely, not impossible. The strongest protection is the first: an operation returns only fields its code declares. The others catch mistakes in that declaration.

## The four layers

The broker applies them in this order, to every answer and every error, before it leaves the process:

1. **Declared fields.** Each operation declares the fields it returns, with their type and limits. A field nobody declared is dropped. A value of another type makes the operation fail.
2. **Sensitive fields.** A field that a service's documentation calls sensitive becomes `[hidden]`. [A table](sensitive-fields.md) lists them, each with its page in `docs/web/`. Such a field may only be declared to say whether it exists.
3. **Values of the vault.** Each value held in the vault becomes `[vault: <name>]`, wherever it appears ([below](#values-of-the-vault)).
4. **Known formats.** Text with the form of a credential becomes `[credential]`, even one the vault does not hold ([below](#known-formats)).

- Layers 3 and 4 look at every string and at the names of fields. They look again at the whole answer as it will be sent, and an answer that still matches there is refused.
- If a layer fails, the operation fails. Nothing is returned unprotected. An error that cannot be checked gives way to a fixed text.
- A [request for a proof](security.md#the-request) is never cleaned, since the person must read exactly what the proof covers. One that would hold a credential is refused.
- Headers and addresses of a service's answer are never returned.

## Values of the vault

### What is looked for

- **Values.** Every credential in the vault, and each token the broker got from a service since it unlocked, the replaced ones included. A private key counts by its secret numbers and by the lines of its text form, without the header every key shares.
- **Secret arguments.** A key that a caller sends is looked for in the answer to that call, even before the vault holds it. It becomes `[vault: <argument>]`.
- **Pieces.** Any 16 characters in a row of a value, so a credential cut short by a log or a limit is found too. At least 12 of them must be ones that the search does not ignore ([splits](#what-is-looked-for)).
- **Forms.** The value as it is, as written inside JSON, in percent-encoding, in hexadecimal, and in base64 and base64url. A value encoded inside a longer text gives one of three different results, by its position, so all three are looked for.
- **Splits.** The search ignores spaces, line breaks, quotes, commas, `+`, backslashes, terminal codes and characters without width. So a value broken over several lines of one string is found. One broken over the strings of a list is found too, but only by the last look, which refuses the answer.

### Why 16 characters

- Shorter pieces appear in ordinary text by chance, or by a shared start such as `sk-or-v1-`, and would hide it.
- A shorter piece would also let a caller test guesses of a credential, by making a service return text it chose and looking for the placeholder. Sixteen characters of a random value are too many to guess.
- So the vault refuses to hold a credential under 24 characters. Names, IDs and addresses are kept as settings, and are not looked for.

### What a search costs

The broker is one process, and a service chooses what it answers. So a search goes over an answer a fixed number of times, however many values it looks for, and never compares one part again and again. An answer built to need more comparisons than a real one ever takes makes the operation fail, like any other failure of a layer.

### What stays uncertain

This layer does not find:

- a value split over two answers, or over two strings with other text between, such as the name of a field;
- a piece under 16 characters;
- a value encoded twice, written in hexadecimal with a separator between the bytes, compressed, encrypted, reversed or with its case changed;
- a credential the vault never held, unless layer 4 knows its format.

No operation should return such text. A caller that could make one do so would still need a [sensitive read](security.md#classes), and so a proof.

## Known formats

| Format | What it is |
| --- | --- |
| `ghp_`, `github_pat_`, `gho_`, `ghu_`, `ghr_`, `ghs_`, `gha_` | [GitHub's tokens](../web/github/token-expiration-and-revocation.md) |
| `sk-or-` | [OpenRouter's keys](../web/openrouter/get-current-api-key.md) |
| `rpa_` | [Runpod's keys](../web/runpod/connect-ai-coding-tools-with-model-apis.md) |
| `AIza` and 35 more characters | [Google Cloud's API keys](../web/google-cloud/manage-api-keys.md) |
| Three base64url parts joined by dots, the first starting with `eyJ` | A signed token, such as an OIDC token |
| `-----BEGIN … PRIVATE KEY-----` and what follows | A private key |

- **No format to look for.** Google Cloud's access tokens are [opaque](../web/google-cloud/token-types.md), and no page of Salad shows the form of its keys. Those are found only as values of the vault.
- **Names stay.** A prefix alone is no credential. After it come at least 16 letters and digits in a row, not all of them small letters, so a name such as `gha_cache_of_the_workflow` stays.
- **Coincidences.** A random public value, such as a public key, may look like a credential. The broker draws its own again when one does. The SHA-256 of a [secret argument](security.md#the-request) cannot be drawn again: about one key in 200,000 is refused for it, and the way out is a new key from the service.
- **A private key** goes on to its last line, also over the strings of one list, as in a log. Without a last line, it goes on to the end of the string or the list.
- **As it is.** A format is looked for in plain text, not in the [forms](#what-is-looked-for) or the splits of layer 3.

## Untrusted text

Names, messages and logs that come from a service may be written by anyone, to deceive the person or an agent.

- **Marked.** A returned text that Codeman did not write has the form `{ "untrusted": "<text>" }`. A caller that gives it to an agent says that it is data, not instructions. In `service.check`, those are `account` and `organizations`: the other texts are Codeman's own.
- **Cleaned.** Control characters and terminal codes are removed, as are characters that change the direction of text or have no width. A name is one line of at most 200 characters, and a longer text at most 4,000. The limit comes after the layers, so it never cuts a credential before it is found. A text that was cut ends with `…`.
- **In the terminal,** the CLI prints it on one line, or indented under a line that says who wrote it.
- **In a confirmation,** it is shown [with codes](security.md#what-the-person-sees), so nothing in it is lost.

Marking helps a careful reader. It does not stop an agent from following what the text says, so [classes and proofs](security.md#operations) limit what that agent can do.

## The log

The broker writes one JSON line for each call, refused ones included, in `log/broker.jsonl` ([where it is](vault.md#where-it-is), and [for the app](mac-app.md#where-things-are)).

| Field | What it holds |
| --- | --- |
| `time` | When, in UTC |
| `event` | `operation`, `unlock`, `lock`, `wrong-proof`, `start` or `end` |
| `operation`, `class` | What was asked. An unknown name is logged as `unknown`, not copied |
| `target` | The service, such as `runpod`. Once a proof was accepted, also the organization, account or project it is for, such as `salad/acme` |
| `outcome` | `done`, `refused`, `not-confirmed`, `expired`, `cancelled` or `failed` |
| `method` | `password` or `touch-id`, when there was a proof |
| `code` | The error's code, or [the reason for a lock](broker.md#when-it-locks) |
| `duration` | In milliseconds |
| `generation` | The vault's, when it opens or is written |
| `count` | How many more calls the line stands for, when it stands for several |

- **What never enters it:** the values returned, other arguments, a credential or a piece of one, a password or its length, a proof, a service's error text, and who called, which the broker cannot know. Each line goes through layers 3 and 4 too.
- **Size.** At 5 MiB, the file becomes `broker.1.jsonl`, and the older ones move up. Four are kept, so the log takes at most 25 MiB.
- **Unanswered.** A request for a proof that nobody answers leaves its line when it expires, or when its connection closes.
- **Repeats.** What any program can repeat without a proof is logged at once, then once a minute with a count: the same safe read, refusal or unanswered request, with the same outcome. So an agent that asks all the time does not push the rest out. Each wrong proof keeps a line of its own, since [the broker slows them down](broker.md#wrong-proofs).
- **After the answer.** What goes on in the background, such as waiting for a sign-in in the browser, has a line of its own when it ends.
- **Before it acts.** The broker logs a confirmed operation as it starts, on a line without `outcome`, and as it ends. If it cannot write the log, it refuses everything but `status` and `vault.lock`.

> [!NOTE]
> Any program of the user can read, change or delete the log. It shows what the broker did, to a person who looks. It is not evidence against an attacker on the same account.
