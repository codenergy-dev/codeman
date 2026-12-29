# The operator's credentials

This page lists what [the vault](vault.md) holds for each service: what it reaches if stolen, how long it lasts, and how to revoke it. The credentials of Codeman's jobs are others, in [secrets](../security/secrets.md).

> [!IMPORTANT]
> Never put a credential of Codeman's jobs in the vault. Each one here is made for the operator, so revoking it stops no run. The one exception is [Salad](#sharing-the-jobs-user), when the operator shares the jobs' user.

## Summary

| Service | What the vault holds | Reach if stolen | Lasts |
| --- | --- | --- | --- |
| [GitHub](#github) | A person's sign-in to the operator App, and the App's client secret | Reading what both the person and the App can, the code of private repositories included | 8 hours for the access token, 6 months for the refresh token |
| [Google Cloud](#google-cloud) | A private key of the vault's own | Reading the backend and the project's setup | Until its public half is removed |
| [OpenRouter](#openrouter) | A management key of the operator's own | Creating keys that spend the account's credits, and changing the others | Until it is deleted |
| [Runpod](#runpod) | A key with the Read Only permission | Reading the account | Until it is deleted |
| [Salad](#salad) | The API key of a Salad user | Everything that user can do, spending included | Until it is changed |

- Whoever has one of these can use it from any computer.
- `service.disconnect` deletes the credential from the vault, and says what is left to do at the service. A copy taken before still works until then.
- After a theft, revoke at the services first. Changing the vault's password does not help.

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

> [!IMPORTANT]
> This was read in GitHub's documentation, and not yet tried. Step 1 of the [plan](../plans/2026-12-29-operate-codeman-from-an-app-and-a-cli.md#1-try-the-risky-parts) checks that GitHub accepts these addresses. If it does not, the person signs in with [a code](#the-device-flow).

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

- The broker trades the code before it answers the browser, and its answer sends the browser to an address without the code.
- Step 1 checks that GitHub refuses the same code a second time.
- If the registration does not end, the broker says so. The person deletes the App on GitHub and starts again, since another program may have received the code.

### The device flow

Another person of the pool signs in with a code, which needs no client secret, once an owner ticks **Enable Device Flow**.

> [!WARNING]
> With the device flow on, anyone who knows the App's public client ID can send a person a code, and get their sign-in if they enter it. GitHub advises [against turning it on without a reason](../web/github/best-practices-for-creating-a-github-app.md#dont-enable-device-flow-without-reason). Turn it on to add a person, and off right after.

Enter a code on GitHub only when your own computer has just shown it to you.

### Revoke

1. Disconnect GitHub. The broker sends both tokens to GitHub's [revocation endpoint](../web/github/revocation.md), which does not confirm what it revoked.
2. On GitHub, under **Settings → Applications → Authorized GitHub Apps**, revoke the operator App. [Every token](../web/github/token-expiration-and-revocation.md#token-revoked-by-the-user) of that authorization stops working.
3. If the vault may have been stolen from the computer that registered the App, make a new client secret in the App's settings, and delete the old one.

## Google Cloud

The vault is an identity provider of its own. It signs a short-lived token, which Google trades for an hour's access as the operator's [service account](../glossary.md#account), with read-only roles.

> [!WARNING]
> The [operator's identity pool](../glossary.md#operators-identity-pool) is separate from the [Workload Identity pool](../glossary.md#workload-identity-pool) of Codeman's jobs. Every identity of the jobs' pool may act as [Codeman's service account](../installation/backend-maintenance.md), which writes to the backend. Never add the operator's provider or keys to it.

- **What is stored.** A private key, made by the broker and never written elsewhere. Only its public half leaves the computer, in the script the person runs in Cloud Shell. No Google credential reaches the computer.
- **One key for each vault.** The provider holds [up to 8](../web/google-cloud/configure-workload-identity-federation-with-other-identity-providers.md#oidc), each with its own `kid`. So another person or computer adds a key, and never copies one.
- **Reach.** Reading every record of the [backend](../backend/data-layout.md), which holds no secret, its rules, the pool and the project's policy. The account's roles make it read-only, not the token.
- **Lifetime.** The key has no end. The tokens the vault signs last 5 minutes, and the access they give at most an hour.

### The issuer

The provider names an issuer, an address that identifies who signs. While keys are uploaded, Google does not visit it. If someone [deletes the uploaded keys](../web/google-cloud/configure-workload-identity-federation-with-other-identity-providers.md#delete-all-uploaded-oidc-jwks), Google fetches the keys from that address. Whoever controls it would then be accepted as the vault.

So the issuer is under `.invalid`, a domain that nobody can register, such as `https://operator.codeman.invalid`. Step 1 of the plan checks that Google accepts it. If it does not, the issuer must be an address Codeman controls.

### Revoke

- **One vault:** upload the provider's keys again [without that one](../web/google-cloud/configure-workload-identity-federation-with-other-identity-providers.md#update-oidc-jwks). An access already given lasts up to an hour more.
- **At once, for every vault:** disable the operator's service account, which [refuses the tokens it already gave](../installation/backend-maintenance.md#emergency-stop). Codeman's jobs use another account, and go on.

## OpenRouter

- **What is stored.** A management key made for the operator, not [the one of Codeman's jobs](../glossary.md#management-key).
- **Reach.** OpenRouter's recorded pages describe no read-only management key. A stolen one [creates keys without limits](../web/openrouter/create-a-new-api-key.md), and lists, changes and deletes the account's others.
- **What holds it back.** Only the broker's code, which offers nothing but reads. Prepaid credits without automatic refill bound the loss.
- **Revoke.** Delete the key in OpenRouter's settings, then look for keys you did not create.

## Runpod

- **What is stored.** A key with the [Read Only](../web/runpod/manage-credentials.md) permission. The operator tells the person to choose it, and says that it could not check it when Runpod does not report a key's permission.
- **Reach.** Reading the account: its pods, endpoints and billing. That includes the environment variables of pods and endpoints that are not Codeman's, which may hold secrets.
- **Lifetime.** The recorded page mentions no expiry.
- **Revoke.** Disable or delete the key in Runpod's console.

## Salad

- **What is stored.** A Salad user's API key. Each user has [one key](../web/salad/using-the-api.md#authentication), which reaches every organization and project of that user, with no narrower permission in the recorded pages.
- **Reach.** Everything the user can do, including creating containers that spend the credits.
- **A user of its own is recommended**: a second Salad user, which belongs only to Codeman's organization. Its key is revoked, and its requests are counted, apart from the jobs'. It does not reach less: it can spend the same credits.
- **Revoke.** As that user, choose **Change API Key** in Salad's portal, with the previous key ending **Now** ([refreshing](../web/salad/using-the-api.md#refreshing-api-keys)).

### Sharing the jobs' user

The operator also works with the Salad user of Codeman's jobs. The vault then holds the same key as the secret [`CODEMAN_SALAD_API_KEY`](../security/secrets.md#salad-api-key).

| When | What happens | What to do |
| --- | --- | --- |
| Connecting Salad | Nothing, if the key is copied. **Change API Key** makes another, and ends the jobs' | Copy the current key from Salad's portal |
| Every day | The operator and the jobs share [240 requests a minute](../web/salad/using-the-api.md#rate-limits). Past them, a job's request to Salad may fail | Nothing: the broker sends at most 20 a minute |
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
