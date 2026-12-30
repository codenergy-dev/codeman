# The operator's credentials

This page lists what [the vault](vault.md) holds for each service: what it reaches if stolen, how long it lasts, and how to revoke it. The credentials of Codeman's jobs are others, in [secrets](../security/secrets.md).

> [!IMPORTANT]
> Never put a credential of Codeman's jobs in the vault. Each one here is made for the operator, so revoking it stops no run. The one exception is [Salad](#sharing-the-jobs-user), when the operator shares the jobs' user.

## Summary

| Service | What the vault holds | Reach if stolen | Lasts |
| --- | --- | --- | --- |
| [GitHub](#github) | A person's sign-in to the operator App, and the App's client secret | Reading what both the person and the App can, the code of private repositories included | 8 hours for the access token, 6 months for the refresh token |
| [Google Cloud](#google-cloud) | A private key of the vault's own | Reading the backend and the project's setup | Until its public half is removed |
| [OpenRouter](#openrouter) | A read-only management key of the operator's own | Reading the account: its keys' names and limits, its use and its credits | Until it is deleted, or expires |
| [Runpod](#runpod) | A key with the Read Only permission | Reading the account | Until it is deleted |
| [Salad](#salad) | The API key of a Salad user | Everything that user can do, spending included | Until it is changed |

- Whoever has one of these can use it from any computer.
- `service.disconnect` deletes the credential from the vault, and says what is left to do at the service. A copy taken before still works until then.
- After a theft, revoke at the services first. Changing the vault's password does not help.

## Connecting

`service.connect` adds a service, `service.replace` changes the credential of one that is connected, and `service.disconnect` forgets it. Each needs [a proof](security.md#proofs). What they take depends on the service:

| `service` | `how` | Other arguments | What it does |
| --- | --- | --- | --- |
| `github` | `register` | `owner`, `kind`, `pool` | Gives the page that [registers the App](#registering-the-app). Only `service.connect` has it |
| `github` | `sign-in` | None | Gives the address to [sign in](#signing-in) to the App of this vault |
| `github` | `code` | `client-id` | Gives the code of [the device flow](#the-device-flow), for the App of another vault |
| `google` | `script` | `project` | Makes a key, and gives the `command` that runs [the setup script](#the-setup-script) with its public half, and the `source` where the script is read. With `service.replace`, the command also [removes the earlier key](#removing-a-key), at its end |
| `google` | `finish` | `project-number` | Tries the key until Google accepts it, then puts it in use |
| `openrouter`, `runpod` | None | `key` | Checks the key, then keeps it |
| `salad` | None | `organization`, `key` | The same, for one organization |

- **A key is checked** when it is given, before the person confirms, and again right after. One that does not work is never kept.
- **The answer has `advice`**: what the person does next outside the operator, each with a code that an interface can translate. One that is a command to paste also has the `command`, and the `source` where its script is read.
- **`service.check`** is a [safe read](security.md#classes). It calls the service, and gives a state: `missing`, `unfinished`, `waiting`, `connected`, `refused` or `unreachable`. It says when it looked, since the same check within 30 seconds [gets the earlier answer](broker.md#network).

The smallest read that proves each credential works, always a `GET` for a provider's key:

| Service | What the check calls | What it says of the permission |
| --- | --- | --- |
| GitHub | [`GET /user`](../web/github/rest-api-endpoints-for-users.md) and [`GET /user/installations`](../web/github/rest-api-endpoints-for-github-app-installations.md) | The App's own are read-only |
| Google Cloud | The [exchange](#google-cloud) for a token of the service account | Nothing of each role, which only a read with it proves |
| OpenRouter | [`GET /api/v1/key`](../web/openrouter/get-current-api-key.md) | Whether it is a management key. Any other is refused. It does not say whether the key is read only |
| Runpod | [`GET /v2/account`](../web/runpod/get-your-account.md) | Nothing, so the operator says that Runpod does not report it |
| Salad | [`GET …/organizations/{organization}/quotas`](../web/salad/get-quotas.md) | Nothing: [no key is read-only, or for one organization](../web/salad/build-with-ai-agents.md) |

## GitHub

The [operator App](../glossary.md#operator-app) is a second GitHub App, one for each [pool of organizations](../glossary.md#pool-of-organizations). The [App that runs Codeman](../glossary.md#github-app) does not change, and no run uses the operator App.

| Value | Kept | Why |
| --- | --- | --- |
| The access token, `ghu_` | Yes | Reads GitHub for 8 hours |
| The refresh token, `ghr_` | Yes | Gets the next pair. Using it [ends the pair before](../web/github/refreshing-user-access-tokens.md) |
| The App's client secret | Yes, on a computer that signs in through the browser | GitHub [requires it](../web/github/generating-a-user-access-token-for-a-github-app.md#using-the-web-application-flow-to-generate-a-user-access-token) to sign in that way, and to renew that sign-in |
| The App's private key and webhook secret | No | They come with the App's registration. The broker drops them at once, and never writes them |

- **Reach.** The App's permissions are read-only: metadata, contents, Actions, variables, the names of secrets, and the organization's installations. A token reads what [both the person and the App](../web/github/generating-a-user-access-token-for-a-github-app.md#about-user-access-tokens) can.
- **The client secret alone** reads nothing. With it, someone can present a program of theirs as the App, and use a stolen refresh token.
- **The private key** stays registered at GitHub, with no copy known: GitHub [does not delete an App's only key](../web/github/managing-private-keys-for-github-apps.md#deleting-private-keys). An owner of the App can make a new one at any time.

### Signing in

1. The person confirms `service.connect`.
2. The broker listens on [one of its loopback ports](#the-loopback-ports), for up to 10 minutes. Only then does it give an address, which the CLI or the app opens in the browser.
3. The person signs in at GitHub, which sends the browser back with a code. The broker accepts one return, on one path, with the right `Host` header and the `state` it made, of 32 random bytes. It refuses any other request, and goes on waiting.
4. It trades the code for the tokens itself, with the PKCE verifier and the client secret. None of these ever reaches the CLI or the app.
5. It stops listening, and says which GitHub account signed in, and which organizations it sees.

### The loopback ports

GitHub sends the browser back only to an address registered in the App. Without wildcard matching, it [must match exactly](../web/github/about-the-user-authorization-callback-url.md#wildcard-matching-for-callback-urls). With it, the port still must. The page names no exception for an address on the same computer. In step 1's trial, GitHub did accept a port that was not registered. The operator does not rely on it, since nothing documents it: the App registers a fixed list.

```text
http://127.0.0.1:17653/github/return
http://127.0.0.1:19653/github/return
http://127.0.0.1:23653/github/return
http://127.0.0.1:27653/github/return
http://127.0.0.1:29653/github/return
```

- **In the code and in the App.** The manifest gives these as `callback_urls`, five of the 10 that GitHub allows. They are below the ports that macOS and Linux give to outgoing connections by default.
- **The first that is free.** The broker takes it, and names it in `redirect_uri`. It never shares a port, and keeps it until the sign-in ends.
- **None free.** The sign-in fails before the browser opens. It says which ports were tried, and that another program holds them.
- **Wildcard matching stays off.** The manifest has no field for it. It was off in the new App of step 1's trial.
- **A change of the list** reaches only new Apps. An owner adds the new address to an existing one by hand.

### What another program can do with a port

Every program on the computer can use the loopback, those of other users included.

| Another program | What it gets |
| --- | --- |
| Holds one port, or all of them | Nothing. With one, the broker uses the next. With all, the sign-in cannot start |
| Sends requests to the broker's port | Nothing: without the `state`, each is refused |
| Takes the port after the broker stopped or crashed, and gets the return | The code and the `state`. The code is useless without the PKCE verifier, in the broker's memory, and the client secret, in the vault |
| Starts a sign-in of its own, to a port it holds | At most a code for its own verifier. It still lacks the client secret |
| Reads the address as the CLI opens the browser, in the list of processes | The `state` and the PKCE challenge. It could have its own GitHub account signed in, in place of the person's |

For the last case, the broker says which account signed in, and the person checks it. If it is another, they disconnect.

### Registering the App

Registering uses the same ports, with `redirect_url` in [the manifest](../web/github/registering-a-github-app-from-a-manifest.md). Its return is more delicate. The code in it gives the App's private key and client secret, and neither PKCE nor a secret protects it: whoever has the code can trade it, for up to an hour.

- The manifest goes to GitHub in a form, so the address to open is a page of the broker itself, on the same port. It is served once, at an address with 32 random bytes.
- The App is public only for a [pool of organizations](../glossary.md#pool-of-organizations), since a private one [can be installed only by its owner](../web/github/making-a-github-app-public-or-private.md).
- The person installs the App on the repositories that use Codeman, with **Only select repositories**. So a stolen sign-in does not reach the code of the others.
- The broker trades the code before it answers the browser, and its answer sends the browser to an address without the code.
- It refuses an App of another owner, or with a permission that is not to read.
- If the registration does not end, the broker says so. The person deletes the App on GitHub and starts again, since another program may have received the code. The vault remembers it until then, even after a crash.

### Staying signed in

- The broker renews the sign-in when the access token has less than 5 minutes left. Calls at the same time share one renewal.
- GitHub ends the earlier pair at once, so the new one is written in the vault before it is used. If the write fails, the broker keeps the pair in memory, and writes it before anything else uses it.
- If the broker ends between GitHub's answer and the write, the pair is lost. The check then says to sign in again.
- Two vaults cannot share a sign-in: the first renewal ends the other's pair. This is why [importing a vault](mac-app.md#importing-the-vault-of-a-clone) into the app will be a move.
- A new sign-in first revokes the earlier one. If it then fails, the person signs in again.

### The device flow

Another person of the pool signs in with a code, which needs no client secret, once an owner ticks **Enable Device Flow** in [the App's settings](#the-apps-pages). The `client-id` that `service.check` shows on the first computer names the App.

> [!WARNING]
> With the device flow on, anyone who knows the App's public client ID can send a person a code, and get their sign-in if they enter it. GitHub advises [against turning it on without a reason](../web/github/best-practices-for-creating-a-github-app.md#dont-enable-device-flow-without-reason). Turn it on to add a person, and off right after.

Enter a code on GitHub only when your own computer has just shown it to you.

### The App's pages

The vault that registered the App knows its owner and its slug, so its advice links to the App's own pages:

| Owner | Settings, with **Enable Device Flow** | Deletion |
| --- | --- | --- |
| Organization | `https://github.com/organizations/<owner>/settings/apps/<slug>` | The same, with `/advanced` |
| User | `https://github.com/settings/apps/<slug>` | The same, with `/advanced` |

- GitHub documents how to reach [the settings](../web/github/modifying-a-github-app-registration.md#navigating-to-your-github-app-settings) and [the deletion](../web/github/deleting-a-github-app.md#deleting-a-github-app-1), and not these addresses.
- A registration that did not end has only a name, which the person may have changed on GitHub. Its advice links to the owner's list of Apps.

### Revoke

1. Disconnect GitHub. The broker sends both tokens to GitHub's [revocation endpoint](../web/github/revocation.md), which does not confirm what it revoked. The vault forgets the App's client secret too, so this computer can only go back to the same App with [a code](#the-device-flow).
2. On GitHub, under **Settings → Applications → [Authorized GitHub Apps](https://github.com/settings/apps/authorizations)**, revoke the operator App. [Every token](../web/github/token-expiration-and-revocation.md#token-revoked-by-the-user) of that authorization stops working.
3. If the vault may have been stolen from the computer that registered the App, [delete the App](#the-apps-pages) and register another, or make a new client secret in the App's settings and delete the old one. No operation puts a new secret in a vault, so that computer then signs in to the same App with [a code](#the-device-flow).

## Google Cloud

The vault is an identity provider of its own. It signs a short-lived token, which Google trades for an hour's access as the operator's [service account](../glossary.md#account), with read-only roles.

> [!WARNING]
> The [operator's identity pool](../glossary.md#operators-identity-pool) is separate from the [Workload Identity pool](../glossary.md#workload-identity-pool) of Codeman's jobs. Every identity of the jobs' pool may act as [Codeman's service account](../installation/backend-maintenance.md), which writes to the backend. Never add the operator's provider or keys to it.

- **What is stored.** A private key, made by the broker and never written elsewhere. Only its public half leaves the computer, in the command the person runs in Cloud Shell. No Google credential reaches the computer.
- **What stays.** The public IDs of the keys that the vault gave up, each with its project, so that `doctor` can [look for them](#removing-a-key). They give access to nothing, and are all that stays after Google Cloud is disconnected.
- **One key for each vault.** The provider holds [up to 8](../web/google-cloud/configure-workload-identity-federation-with-other-identity-providers.md#oidc), each with its own `kid`. So another person or computer adds a key, and never copies one.
- **Reach.** Reading every record of the [backend](../backend/data-layout.md), which holds no secret, its rules, the pool and the project's policy. The account's roles make it read-only, not the token.
- **Lifetime.** The key has no end. The tokens the vault signs last 5 minutes, and the access they give at most an hour.

### Scopes

Each token asks for the narrowest [scope](../web/google-cloud/method-projects-serviceaccounts-generateaccesstoken.md) that the documentation lists for its reads:

| Token | Scopes |
| --- | --- |
| Of `service.check` and `service.connect`, and of Codeman's jobs | `datastore` |
| Of [`doctor`](doctor.md) | `datastore`, `firebase.readonly`, `cloudplatformprojects.readonly` and `iam` |

Google lists no read-only scope for Firestore's data or [the identity pools](../web/google-cloud/method-projects-locations-workloadidentitypools-get.md). There, only the account's roles keep the token to reading.

### The setup script

An owner of the project runs [`google-setup.sh`](../../src/operator/google-setup.sh) in Cloud Shell, after reading it. Run again, it keeps what exists and goes on from where it stopped.

The broker gives one command to paste there. It downloads the script to a file, checks the file's SHA-256, and runs it only if that is right:

```sh
curl -fsSL -o codeman-operator.sh https://raw.githubusercontent.com/codenergy-dev/codeman/<commit>/src/operator/google-setup.sh && echo '<SHA-256>  codeman-operator.sh' | sha256sum -c && bash codeman-operator.sh <project ID> <public key>
```

- **Pinned.** The commit and the SHA-256 are constants of the broker's code, in [`google-setup.ts`](../../src/operator/google-setup.ts). So the script that runs is the one at the address given to read, whatever `main` has by then. Cloud Shell runs [Debian-based Linux](../web/google-cloud/how-cloud-shell-works.md), where `sha256sum` checks it.
- **The arguments.** The public key is its two numbers in base64url, joined by a dot, which no shell needs quoted. The script asks for an argument that is missing. It refuses a project that is not an ID, and a key that is not a point of the curve P-256, such as a private one. After `--remove`, it takes only [IDs of keys](#removing-a-key), of 32 hexadecimal characters.
- **Without the download.** In Cloud Shell, choose **More → Upload** to [send the file](../web/google-cloud/manage-files-with-cloud-shell.md) from your clone, then run `bash google-setup.sh`.

| It creates | Name | Never touched |
| --- | --- | --- |
| A service account | `codeman-operator` | The account of Codeman's jobs, `codeman` |
| An identity pool | `codeman-operator` | The jobs' pool, `codeman` |
| A provider in that pool | `vault` | The jobs' provider, `github` |

- **Roles.** The account gets [`datastore.viewer`](../web/firebase/identity-and-access-management-iam.md), [`firebaserules.viewer`](../web/google-cloud/firebase-security-rules-roles-and-permissions.md), [`iam.workloadIdentityPoolViewer`](../web/google-cloud/identity-and-access-management-roles-and-permissions.md) and [`browser`](../web/google-cloud/browser-roles-and-permissions.md) in the project. Only one identity of the pool may act as it.
- **APIs.** It enables the ones that these reads need.
- **Other vaults' keys stay.** An upload replaces every key of the provider, so the script uploads those that were there with its own, then looks again. With 8 keys already, it stops and names them, even when it replaces one: making room first would end the key in use.
- **What it did not make stays.** It stops at a provider with another issuer, condition or mapping, and at a pool, a provider or an account that someone deleted or disabled.
- **New access takes minutes.** Google may refuse it at first with `PERMISSION_DENIED`. The script waits up to 10 minutes, and `service.connect` up to 8, trying again on that refusal only.

To change the script:

1. Set `SETUP_SHA256` to its new hash and `SETUP_COMMIT` to 40 zeros, and commit both with the script.
2. Set `SETUP_COMMIT` to the full SHA of that commit, and commit again. Push the two together, without squashing them.

A test fails until the script, its hash and its commit agree.

> [!NOTE]
> Run the script for two vaults one after the other. `gcloud` cannot refuse an upload based on keys that changed meanwhile, so two at the same moment may lose a key. The script looks again after its upload, and running it again puts its key back.

### Removing a key

A key that a vault gave up reads the backend for whoever has a copy of it, such as in an old backup of the vault, until an owner removes its public half. The vault cannot do it, since its roles only read. The [setup script](#the-setup-script) does, with the commands that the vault gives:

| When | The command | What it does |
| --- | --- | --- |
| Replacing the key | `bash codeman-operator.sh <project ID> <public key> --remove <key ID>` | Adds the new key, then removes the earlier one once you agree |
| Disconnecting Google Cloud, or later, from `doctor` | `bash codeman-operator.sh <project ID> --remove <key ID>…` | Only removes the keys |

Each has the same download and check before it. It names only keys that this vault held, in the project where they are, and an unfinished one too. The keys of other vaults stay.

To replace a key:

1. Run `codeman connect google --project <ID> --replace`, and paste the command in Cloud Shell. The script adds the new key, prints the project number, and waits. Both keys work now.
2. Give the number on your computer. The vault changes to the new key only once Google accepts it.
3. When it says that Google Cloud is connected, answer `y` in Cloud Shell. The script removes the earlier key.

- **Why the removal is last.** Until step 2 ends, the vault uses the earlier key. Whoever stops before it keeps a connection that works, and at worst two keys.
- **If Cloud Shell closed meanwhile,** paste the command that step 2 gives. It only removes.
- **If you answered `y` too early,** the vault's key is refused. Finish step 2, which uses the new one.
- **Run again,** the script says that a key is already gone, and changes nothing.
- **The access already given** lasts up to an hour more.

`codeman doctor` warns while the connected project [still accepts a key that this vault gave up](doctor.md#the-operators-reach), and gives the command again. It says how many keys of other computers or earlier vaults there are, without calling them a problem.

> [!TIP]
> To remove a key of a computer or a vault that is gone, find its ID in the provider, and run the second command with it:
>
> ```sh
> gcloud iam workload-identity-pools providers describe vault --workload-identity-pool=codeman-operator --location=global --project=<project ID> --format='value(oidc.jwksJson)'
> ```

#### The last key

The provider, the pool and the account always stay, so a later `codeman connect google` only adds a key. Nothing is deleted, since [a deleted ID cannot be used again](../web/google-cloud/manage-workload-identity-pools-and-providers.md) for 30 days.

To remove every uploaded key, Google's documentation says to [upload an empty file, with the issuer](../web/google-cloud/configure-workload-identity-federation-with-other-identity-providers.md#delete-all-uploaded-oidc-jwks). Google then fetches the keys from [the issuer](#the-issuer), which nobody can register, so it accepts no token. On 2026-12-30, a real project took the empty file, and a later connection worked. If Google refuses it, the script stops and the key stays: [disable the account](#revoke-1) instead.

### The issuer

The provider names an issuer, an address that identifies who signs. While keys are uploaded, Google does not visit it. If the uploaded keys [are all deleted](../web/google-cloud/configure-workload-identity-federation-with-other-identity-providers.md#delete-all-uploaded-oidc-jwks), as [for the last one](#the-last-key), Google fetches the keys from that address. Whoever controls it would then be accepted as the vault.

So the issuer is under `.invalid`, a domain that nobody can register, such as `https://operator.codeman.invalid`. Google accepted it in step 1's trial.

### Revoke

- **One vault:** disconnect Google Cloud in it, and run [the command that it gives](#removing-a-key). Without that vault, find the ID of its key as that section says.
- **At once, for every vault:** disable the operator's service account, which [refuses the tokens it already gave](../installation/backend-maintenance.md#emergency-stop). Codeman's jobs use another account, and go on.

## OpenRouter

- **What is stored.** A management key made for the operator, not [the one of Codeman's jobs](../glossary.md#management-key). Any other kind of key is refused.
- **How to make it.** Choose the [**Read only** access level](../web/openrouter/management-api-keys.md), for the whole organization: a key of one workspace cannot read the credits. The operator asks for this, and says that OpenRouter does not report a key's level, so it could not check it.
- **Reach.** Reading the account. It creates, changes and deletes nothing, and calls no model.
- **With Read/write instead,** a stolen key [creates keys without limits](../web/openrouter/create-a-new-api-key.md), and changes and deletes the account's others. Only the broker's code, which offers nothing but reads, holds it back. Prepaid credits without automatic refill bound the loss.
- **Lifetime.** The expiration chosen when it is made. An expired key is refused, and `codeman doctor` says so.
- **Revoke.** Delete the key in OpenRouter's settings. If it was Read/write, look for keys you did not create.

## Runpod

- **What is stored.** A key with the [Read Only](../web/runpod/manage-credentials.md) permission. The operator tells the person to choose it, and says that Runpod does not report a key's permission, so it could not check it.
- **Reach.** Reading the account: its pods, endpoints and billing. That includes the environment variables of pods and endpoints that are not Codeman's, which may hold secrets.
- **Lifetime.** The recorded page mentions no expiry.
- **Revoke.** Disable or delete the key in Runpod's console.

## Salad

- **What is stored.** A Salad user's API key. Each user has [one key](../web/salad/using-the-api.md#authentication), which reaches every organization and project of that user. [No key is read-only, or for one organization](../web/salad/build-with-ai-agents.md).
- **Reach.** Everything the user can do, including creating containers that spend the credits.
- **A user of its own is recommended**: a second Salad user, which belongs only to Codeman's organization. Its key is revoked, and its requests are counted, apart from the jobs'. It does not reach less: it can spend the same credits.
- **Revoke.** As that user, choose **Change API Key** in Salad's portal, with the previous key ending **Now** ([refreshing](../web/salad/using-the-api.md#refreshing-api-keys)).

### Sharing the jobs' user

The operator also works with the Salad user of Codeman's jobs. The vault then holds the same key as the secret [`CODEMAN_SALAD_API_KEY`](../security/secrets.md#salad-api-key).

| When | What happens | What to do |
| --- | --- | --- |
| Connecting Salad | Nothing, if the key is copied. **Change API Key** makes another, and ends the jobs' | Copy the current key from Salad's portal |
| Every day | The operator and the jobs share [240 requests a minute](../web/salad/using-the-api.md#rate-limits). Past them, a job's request to Salad may fail | Nothing: the broker sends at most 20 a minute, and [the app's](mac-app.md#the-app-and-a-clone-on-one-mac) will count its own |
| Disconnecting Salad | The key leaves the vault, and still works for the jobs | Do not change it at Salad |
| The vault or its password may have been stolen | The thief has the jobs' key | Change it at once, ending the previous key **Now**. Then update the secret and the vault |
| Changing the key for any reason | The runs in progress are affected, as below | Follow the steps below |

Changing the key affects the jobs even while Salad still accepts the previous one. Codeman derives the [admin token](../glossary.md#admin-token) and the [account fingerprint](../glossary.md#account-fingerprint) of its pods from it:

- Until the secret is updated, new pod runs fail once the previous key ends.
- A job with the new key cannot end a run that began with the previous one, nor read its usage, so its cost becomes an estimate.
- The first run opened with the new key does not recognize the earlier pods, and terminates them as [orphans](../inference/pods.md#sweeping-orphans), with the runs they serve.

To change it without losing a run:

1. Wait until no run on `salad-pod` is in progress, and start none.
2. In Salad's portal, choose **Change API Key**, with the previous key ending in **1 Hour**.
3. Update `CODEMAN_SALAD_API_KEY` wherever it is set, in every organization of the pool.
4. Replace the key in the vault.
