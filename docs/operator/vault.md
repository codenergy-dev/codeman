# The vault

The [vault](../glossary.md#vault) is one encrypted file with the credentials the [operator](../glossary.md#operator) uses. This page describes the file, its keys, its password, and what happens when it changes, breaks or is copied. What it protects against is in [the operator's security](security.md).

## Where it is

For the CLI of a clone. The app keeps its own vault [in its container](mac-app.md#where-things-are), and will be able to [import](mac-app.md#importing-the-vault-of-a-clone) the one of a clone.

| System | Directory |
| --- | --- |
| macOS | `~/Library/Application Support/Codeman/` |
| Linux | `~/.local/share/codeman/` |

| In the directory | What it is | Mode |
| --- | --- | --- |
| `vault.json` | The vault | `0600` |
| `run/broker.sock` | [The broker's socket](broker.md#the-socket) | `0600`, in a directory `0700` |
| `log/` | [The log](results.md#the-log) | Files `0600`, in a directory `0700` |

- The directory itself is `0700`.
- The home directory comes from the system's list of users, not from `HOME`. `XDG_DATA_HOME` is ignored too. So an environment variable cannot point the CLI at another vault.
- Before using a directory or the file, the core checks that each is not a symbolic link, belongs to the user, and gives nothing to the group or to others. It refuses otherwise, says how to fix it, and changes nothing itself.
- Node.js does not show access control lists, so the check does not see access given through one.

## The password

- **Length.** From 8 to 256 characters, counted as Unicode code points, after NFC normalization. **15 or more is recommended**, which is what NIST [asks for](../web/nist/nist-special-publication-800-63b.md) when a password is the only factor.
- **No rule on its characters.** The core refuses only the obvious, and says why:
  - fewer than 6 different characters;
  - fewer than 8 characters left without "codeman", the user's name and the computer's name;
  - a password that is, from start to end, a run of the alphabet, of digits or of a keyboard's rows, such as `12345678`, in either direction;
  - one of the most common passwords, from a short list in the code.
- **Case.** The last three of these rules ignore it.
- **Unicode.** Text that is not well formed, such as half of a surrogate pair, is refused.
- **Password managers** work: the prompt accepts pasting.

### Encouraging a long password

The minimum is a choice of the maintainer's, below NIST's. So the app and the CLI lead the person to a longer one, whenever a password is chosen:

- Before the person types, they recommend 15 characters or more: a sentence only they would think of, or a password manager's.
- From 8 to 14 characters, they accept the password after one warning: "Short: whoever copies the vault's file could guess it. 15 characters or more are recommended." The person can go back or keep it.
- The app shows the length as the person types, against the 15 recommended, and starts on "Choose another" when it warns. It never calls a password strong, since the length alone does not show it.

### Guessing the password

Whoever copies the file can guess passwords on their own machines, where nothing slows them down but the cost of each guess. That cost comes from Argon2id, and the number of guesses needed comes from the password. So a weak password is the vault's weakest point, and one under 15 characters may be weak.

| Option | Memory | Passes | Lanes | Time on the Mac measured |
| --- | --- | --- | --- | --- |
| OWASP's [minimum](../web/owasp/password-storage-cheat-sheet.md) for servers | 19 MiB | 2 | 1 | 33 ms |
| RFC 9106's [second option](../web/ietf/rfc-9106-argon2-memory-hard-function-for-password-hashing-and-proof-of-work-appl.md) | 64 MiB | 3 | 4 | 97 ms |
| **The vault's** | **512 MiB** | **3** | **4** | **751 ms** |
| More memory, one pass | 1 GiB | 1 | 4 | 937 ms |
| RFC 9106's first option | 2 GiB | 1 | 4 | 1,959 ms |

Measured on 2026-12-29 with Node.js 24.21.0 on an Intel Core i7-8559U with 16 GiB: the median of 5 runs each.

- RFC 9106 says to take the most memory a call can afford, then as many passes as the time allows. The person waits for each confirmation, so the time is held under one second on this 2018 Mac.
- 512 MiB fits a small Linux server. 2 GiB would not, and would strain a computer with 8 GiB.
- The rest follows the RFC: Argon2id, 4 lanes, a random salt of 16 bytes and a key of 32 bytes.

The file records its parameters. The core accepts from 64 MiB with 3 passes up to 2 GiB with 10 passes, with 1 to 8 lanes, and refuses others before spending any memory. A new default reaches a vault at its next change of password.

## Keys

```mermaid
flowchart TD
  password["Password"] -->|"Argon2id, salt"| pk["Password key"]
  touch["Touch ID key<br/>random, in the Mac's keychain"]
  pk -->|HKDF| w1["Wrap key"]
  pk -->|HKDF| p1["Proof key"]
  touch -->|HKDF| w2["Wrap key"]
  touch -->|HKDF| p2["Proof key"]
  w1 -->|"decrypts"| dk["Data key<br/>random"]
  w2 -->|"decrypts"| dk
  dk -->|"decrypts"| body["Body: credentials<br/>and copies of the proof keys"]
```

| Key | Made from | Where it stays |
| --- | --- | --- |
| [Data key](../glossary.md#data-key) | 32 random bytes | In the file, encrypted once for each wrap key. In the broker while unlocked |
| Password key | Argon2id of the password | In the program that asked, until it derives the next two |
| [Touch ID key](../glossary.md#touch-id-key) | 32 random bytes | In the Mac's keychain, [behind Touch ID](security.md#from-touch-id) |
| Wrap key | HKDF-SHA256 of the password key or the Touch ID key | Sent to the broker to unlock, and dropped there once the data key is open |
| [Proof key](../glossary.md#proof-key) | HKDF-SHA256 of the same key, with another label | In the body. It proves a confirmation, and opens nothing |

```text
wrap key  = HKDF-SHA256(key, salt = vault ID, info = "codeman vault wrap v1 <method>", 32 bytes)
proof key = HKDF-SHA256(key, salt = vault ID, info = "codeman vault proof v1 <method>", 32 bytes)
```

`<method>` is `password` or `touch-id`, and the salt is the ID's 16 bytes, not their text. The two keys are apart so that confirming one operation never gives away what opens the file.

## The file

JSON in UTF-8, at most 1 MiB. Bytes are in base64url.

```json
{
  "format": "codeman-vault",
  "version": 1,
  "vault": "<16 random bytes>",
  "generation": 42,
  "keys": [
    {
      "method": "password",
      "kdf": { "name": "argon2id", "memory": 524288, "passes": 3, "lanes": 4, "salt": "<16 bytes>" },
      "nonce": "<12 bytes>",
      "wrapped": "<the data key, encrypted, and its tag>"
    },
    {
      "method": "touch-id",
      "nonce": "<12 bytes>",
      "wrapped": "<the data key, encrypted, and its tag>"
    }
  ],
  "body": { "nonce": "<12 bytes>", "data": "<the body, encrypted, and its tag>" }
}
```

- `memory` is in blocks of 1 KiB, as [Node.js takes it](../web/nodejs/node-doc-api-crypto-md-at-955266b.md).
- `generation` counts the writes of this vault, from 1.
- There is exactly one `password` entry, then at most one `touch-id` entry.
- The file is [canonical JSON](#encryption), with nothing after it. The example has spaces only to be read.
- The bytes must be exactly those the core writes for the same content. So a changed space, or another spelling of the same base64url, makes the file invalid.
- An unknown field, format, version or method makes the core refuse the file, without changing it. A newer version says to update Codeman.

### Encryption

Everything is encrypted with AES-256-GCM, with a tag of 128 bits. A shorter tag is refused.

| What | Key | Nonce | Associated data |
| --- | --- | --- | --- |
| The data key, once for each method | That method's wrap key | 12 random bytes | `format`, `version`, `vault`, and the entry's `method` and `kdf` |
| The body | The data key | 12 random bytes, new at each write | The whole file but `body`: `format`, `version`, `vault`, `generation` and `keys` |

Associated data is one object with the fields of the table, written as canonical JSON after a label, `codeman vault key v1` or `codeman vault body v1`, and a zero byte. A `touch-id` entry has no `kdf`. Canonical JSON has its keys sorted, no space between tokens, and only strings, integers, lists and objects. Only the core writes and reads it.

- **Nonces never repeat.** A wrap key encrypts one data key only, since each new password or Touch ID key has a new salt or value. A data key encrypts once for each write. NIST allows [2^32 encryptions](../web/nist/nist-special-publication-800-38d-recommendation-for-block-cipher-modes-of-operat.md) with random nonces, and a vault is written a few times a day.
- **Nothing can be mixed.** A changed byte, parameter or generation, or an entry added, removed or taken from another copy, makes the body fail to decrypt.

### The body

Decrypted, the body is two parts, one after the other:

1. The proof keys, 32 bytes each, in the order of `keys`. They are outside the JSON so that opening the vault makes no string of them, since a string [cannot be erased](broker.md#memory).
2. Canonical JSON with two objects, `credentials` and `settings`. Each has texts by name, such as `runpod`. A name has lowercase letters and digits, in parts joined by `.` or `-`, and at most 64 characters.

[What operations return](results.md#why-16-characters) says what goes in each, and why a credential has at least 24 characters.

### What is in the clear

Anyone who reads the file sees that it is a Codeman vault, its version, its ID, how many times it was written, whether Touch ID is set up, the parameters of Argon2id, and roughly how much it holds. It does not show which services are connected, but [the log](results.md#the-log) does.

## Writing

The broker alone writes the file. It writes after each operation that changes the vault, and each time GitHub [renews the sign-in](credentials.md#github). A safe read can therefore cause a write.

1. Read the file on disk again. If its `vault` or `generation` is not the one the broker holds, stop, and lock. The core compares every byte, so a file damaged since then is not overwritten either.
2. Encrypt the body with a new nonce and the next generation.
3. Write it to a new file in the same directory, `vault.json.new-<random>`, created with mode `0600` and only if it does not exist. It is opened with `O_SYNC`, so each write waits for the disk.
4. Read that file back, and decrypt it.
5. Look at the file on disk once more, as in step 1, since writing takes time. Rename the new one to `vault.json`.

A crash of the broker leaves either the old file or the new one, whole. A power cut may bring back the old file or, in rare cases, damage it: Node.js refuses to flush a file or a directory under [its permission model](broker.md#the-inspector) ([decision 17](../plans/2026-12-29-operate-codeman-from-an-app-and-a-cli.md#17-flushing-the-vaults-file-or-nodejss-permission-model)). The person then signs in to GitHub again, or connects the services again.

The next broker deletes a leftover `vault.json.new-*`.

## Changing the password

A new password makes a new salt, a new data key and new copies of both. An old copy of the file, with the old password, then opens nothing newer.

The change removes the Touch ID entry, since the broker does not have the Touch ID key to encrypt the new data key with. The app offers to add it again at once.

> [!WARNING]
> A new password does not protect old copies of the file, such as backups. If someone may know the old password, also [revoke the credentials](credentials.md) at their services.

## Adding and removing Touch ID

- **Adding it again**, as after enrolling a new finger, replaces the earlier entry in one write.
- **Removing it**, or replacing it, keeps the data key. The Touch ID key no longer opens the new file, but it opens an older copy, and the data key in it opens newer files. That key is only in the Mac's keychain, so this matters only if someone took it from there. In that case, change the password, which makes a new data key.

## An older copy put back

An older copy of the vault is genuine, so it decrypts: with its password of then, and its credentials of then. The file alone cannot show it.

- While the vault is unlocked, the broker notices at its next write, and stops.
- At an unlock, the broker compares `generation` with the last one in the log. If it went back, it warns that the file may come from a backup.
- Whoever can put the file back can also change the log. So this is a warning for the person who restored a backup, not a protection.

## Backups

- The file may be in a backup: it is as safe there as [its password](#guessing-the-password) makes it.
- The Touch ID key never leaves the Mac, so a restored vault opens with the password.
- A restored GitHub sign-in often fails, since GitHub [ends a refresh token once it is used](../web/github/refreshing-user-access-tokens.md). The person signs in again.
- Codeman makes no copy of its own. An automatic copy would keep old passwords valid.

## Corruption

| What fails | What it means | What the core says |
| --- | --- | --- |
| The JSON, a field or its limits | The file is damaged, or is not a vault | The file cannot be read, and why |
| The data key | The password is wrong, or that entry was changed. The two cannot be told apart | Wrong password, or a damaged file |
| The body, after the data key opened | The file was changed or damaged | The file was changed |

The broker never writes over a file it could not open. `vault.reset` renames it to `vault.json.old-<date>`, such as `vault.json.old-20261229T170852Z`. `vault.create` then makes a new vault, and the person connects the services again. The old file still holds the old credentials, so the core says to revoke them, and to delete the file.
