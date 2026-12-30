# Doctor

`codeman doctor` checks how Codeman is set up, on every organization that [the operator App](../glossary.md#operator-app) reaches, and says how to fix what is wrong. This page lists its checks, what it cannot see, its limits, and the [operations](../glossary.md#operation) behind it.

## Use it

1. [Connect](cli.md#connecting-each-service) the services that Codeman uses. A service that is not connected leaves its own checks without an answer, and stops no other.
2. Run `codeman doctor`. To check less, add `--organization <name>` or `--repository <organization>/<name>`.
3. For each problem, read what it causes, and open the address after **Fix**.
4. Do a [manual run](../installation/setup.md#6-check-the-setup), which proves what `doctor` cannot see.

It only reads. It starts no run, changes nothing at a service, and spends nothing.

## What a check answers

| Answer | Meaning |
| --- | --- |
| Good | What was read is right |
| Problem | Something is wrong, and a run fails or is not safe because of it |
| Warning | It may work, but deserves a look |
| Cannot tell | It was not read, or shows nothing certain, and the check says why. It is never counted as good |

> [!IMPORTANT]
> `doctor` says that a secret exists, and not that it is right: GitHub gives nobody [the value of one](../web/github/rest-api-endpoints-for-github-actions-secrets.md).

Any check may answer "cannot tell" for one of these reasons:

- **The operator:** the vault locked, the service is not connected, or it refused the credential.
- **Permission:** the person who signed in is not an owner of the organization, or the operator lacks a role.
- **The service:** it could not be reached, asked for a pause, or answered something unknown.
- **Another check:** what this one depends on is missing or wrong, such as the variables or the settings.
- **A limit:** a list was cut, or the run ended before this ([limits](#limits)).
- **Another version:** the workflow files are older templates, or the repository runs a Codeman with other templates than this clone's, so its settings may be right there.

## The checks

Each has an ID that does not change, for `--json` and the app.

### The operator's reach

| ID | What it reads | What is not good |
| --- | --- | --- |
| `github.organizations` | Where the operator App is installed | It is installed nowhere that the person sees |
| `github.repositories` | The repositories that the operator App reaches | It reaches none, or not the one asked for |
| `google.keys` | [The keys](../web/google-cloud/method-projects-locations-workloadidentitypools-providers-get.md) of the [operator's identity pool](../glossary.md#operators-identity-pool), against those that this vault gave up | Google still accepts one of these, which is a warning, with the command that [removes it](credentials.md#removing-a-key) |

- A repository without Codeman's files is listed, and is a problem only when it was asked for by name.
- Keys that this vault never held are counted, and are no problem. They belong to other computers or to earlier vaults, and `google.keys` cannot tell which are in use.
- `google.keys` sees only the project that is connected. It cannot tell of a key given up in another project, nor while Google Cloud is disconnected: run the command that the disconnection gives.

### Codeman's App

| ID | What it reads | What is not good |
| --- | --- | --- |
| `app.installed` | The Apps installed on the organization, by the Client ID in the variable | It is not there, or is suspended. With **Only select repositories**, it cannot tell which |
| `app.permissions` | The permissions of that installation | One that [step 1](../installation/setup.md#1-register-the-github-app) asks for is missing, or is only to read |

Only an owner of the organization may list its Apps. A person's own account has no such list.

### Secrets and variables

| ID | What it reads | What is not good |
| --- | --- | --- |
| `secrets.present` | The names of the secrets that reach the repository | One that every run needs is missing |
| `secrets.provider` | The same names, and the settings | One of a provider that the settings use is missing |
| `variables.present` | The variables that reach the repository | One that every run needs is missing or empty |
| `variables.provider` | The variables, and the settings | One of a provider that the settings use is missing or empty |
| `variables.form` | The App's and the backend's variables | One does not have the form that Codeman's jobs accept |
| `credentials.plan` | Whether the repository is private, and where each credential is | A private repository depends on the organization's credentials, which GitHub Free does not allow. It cannot tell the plan |

### Workflow files

They are read on the default branch.

Files from before Codeman's own workflows, up to template version 5, check Codeman out at the commit in `CODEMAN_COMMIT_SHA`, or in the files themselves. They are right for that commit, so they give one warning, in `workflow.select`, that says how to [upgrade](../installation/upgrading.md#how-to-upgrade). Their commit and template version are checked in the same way, and `workflow.token` and `workflow.pipeline` cannot tell.

| ID | What it reads | What is not good |
| --- | --- | --- |
| `workflow.files` | `codeman.yml`, and the pipeline that it names | One is missing |
| `workflow.select` | The job of `codeman.yml` that calls Codeman | There is none, or the file cannot be read |
| `workflow.pin` | What each `uses:` of Codeman pins | A placeholder, a tag or a branch, or a variable that is missing or has no commit |
| `workflow.same-commit` | The commits of both files | They differ |
| `workflow.on-main` | The commit, in Codeman's repository | It does not exist, or is not on `main` |
| `workflow.template` | The version of the templates, in the file and at the commit | They differ |
| `workflow.token` | The permissions of the jobs that reach the backend | One lacks `id-token: write` |
| `workflow.pipeline` | The whole [pipeline](../tasks/pipeline.md) | It breaks a rule that Codeman enforces |

### Settings

They are read by the code that the jobs use.

| ID | What it reads | What is not good |
| --- | --- | --- |
| `settings.organization` | `CODEMAN_SETTINGS` | It has a mistake |
| `settings.repository` | `.codeman/settings.yml` | It has a mistake |
| `settings.model` | Both, together | They give no model, or do not fit each other or their provider |
| `settings.pool` | The `pool` of `CODEMAN_SETTINGS` | It does not include the organization itself |

A mistake is given by its line, without the text there: that text is the settings' own, and `doctor` returns [only its verdict](security.md#classes).

### The backend

It is checked in the Google Cloud project that is connected to the operator. A variable that names another project leaves these checks without an answer.

| ID | What it reads | What is not good |
| --- | --- | --- |
| `backend.database` | [The `(default)` database](../web/google-cloud/method-projects-databases-get.md) | It is missing, or in another mode or edition |
| `backend.rules` | [The rules in force](../web/firebase/method-projects-releases-get.md) | They may let a client in, or there are none |
| `backend.role` | [The project's policy](../web/google-cloud/method-projects-getiampolicy.md) | The service account lacks its role, or has more |
| `backend.provider` | [The pool](../web/google-cloud/method-projects-locations-workloadidentitypools-get.md) and [its provider](../web/google-cloud/method-projects-locations-workloadidentitypools-providers-get.md) | One is missing or disabled, or takes another issuer or audience |
| `backend.condition` | The provider's condition, tried with the identity of each repository | It refuses one, or admits more than Codeman's jobs |
| `backend.impersonation` | Nothing: it can never tell | See [what cannot be seen](#what-cannot-be-seen) |

`backend.condition` evaluates the operators that [the documented conditions](../installation/setup.md#choose-the-attribute-condition) use. With any other, it cannot tell. It is also where a member's ID that a pool forgot shows.

### Providers

Only those that the settings use are checked, or all of them when GitHub cannot be read.

| ID | What it reads | What is not good |
| --- | --- | --- |
| `provider.key` | Whether the provider accepts the operator's own key | It refuses it. That says nothing certain of Codeman's key, so it is a warning |
| `provider.credits` | [OpenRouter's credits](../web/openrouter/get-remaining-credits.md) | None are left, or less than 1 USD, which is a warning. For Runpod and Salad, it cannot tell |

The balance is never returned, only whether it is enough.

### Pools of organizations

They compare the organizations that declare each other in [a pool](../installation/pool.md). A member that the operator does not reach leaves them without an answer.

| ID | What it reads | What is not good |
| --- | --- | --- |
| `pool.list` | The `pool` of each member | They differ |
| `pool.app` | The App of each member | They differ |
| `pool.backend` | The variables of the backend | They differ |
| `pool.commit` | The commit that each repository pins | They differ |
| `pool.salad` | Salad's organization and project, when the settings use Salad | They differ |
| `pool.keys` | Nothing: it can never tell | See [what cannot be seen](#what-cannot-be-seen) |

## The causes of a failed run

[The table of the installation](../installation/setup.md#6-check-the-setup) starts from the log. These are the checks that find the same causes before a run:

| Cause | Check |
| --- | --- |
| A placeholder, or a commit that does not exist | `workflow.pin`, `workflow.on-main` |
| A copy of Codeman's workflow that runs from elsewhere | `workflow.select` |
| A commit that is not on `main` | `workflow.on-main` |
| Different commits in the two files | `workflow.same-commit` |
| A tag or a branch instead of a commit | `workflow.pin` |
| The App's Client ID or key, or its installation | `app.installed`, `secrets.present`, `variables.present`, `variables.form` |
| Files of another version of the templates | `workflow.template` |
| Missing variables of the backend | `variables.present` |
| Variables of the backend in a wrong form | `variables.form` |
| No permission for GitHub's OIDC token | `workflow.token` |
| A condition that refuses the token | `backend.condition`, `backend.provider` |
| A pool that cannot act as the service account | None: `backend.impersonation` cannot tell |
| No role for the service account, or no database | `backend.role`, `backend.database` |
| Malformed settings | `settings.organization`, `settings.repository`, `settings.pool` |

## What cannot be seen

| What | Why | What shows it |
| --- | --- | --- |
| Whether a secret has the right value, or any | GitHub gives only its name | A [manual run](../installation/setup.md#6-check-the-setup), and a task for the provider's key |
| Whether the App with **Only select repositories** has this one | GitHub tells [only the App itself](../web/github/rest-api-endpoints-for-github-app-installations.md) | The installation's page, in the organization's settings |
| Whether the pool's identities may act as the service account | It is in the service account's own policy, which none of the operator's roles reads | The [command of the backend's page](../installation/backend-maintenance.md#who-may-act-as-it) |
| The organization's plan | GitHub shows it only to an App [with a permission](../web/github/rest-api-endpoints-for-organizations.md) that the operator App lacks | The organization's billing page |
| What is left at Runpod and Salad | Their recorded pages have no read of it | Their consoles |
| Whether the members of a pool have the same keys | They are secrets | The next run of each member |
| Codeman on GitHub Enterprise Server | The operator reads only github.com | The run's log |

## Limits

A run never leaves something out without saying it: the check of what was cut cannot tell, with how many were read or which ones were not.

| Limit | Value |
| --- | --- |
| Time | 10 minutes, under [the 15 of the vault](broker.md#locking), which safe reads do not put off |
| Repositories checked | 100. GitHub's limit below allows about 6 a minute, so about 60 in one run |
| Organizations listed | 100 |
| Repositories listed | 200 of each organization |
| Variables, secrets | 120 and 300, of the repository and of the organization each |
| Apps of an organization | 200 |
| Backends | 3 |
| Calls to GitHub, Google Cloud and OpenRouter | [60 a minute each](broker.md#network). A repository starts only when 20 of GitHub's are free |
| Calls to Salad | 20 a minute |

- **Over a minute's limit,** the broker answers `busy`, and `doctor` waits 5 seconds and asks again. So a run of many repositories takes minutes. A terminal and [the Mac app](mac-app.md#the-integrations-screen) show which repository is being read, and the result comes at the end.
- **When a service asks for a pause,** its checks cannot tell, and nothing is asked again.
- **For more repositories,** ask for one organization at a time, or for one repository.

## Operations

`doctor` is a caller of [the broker](broker.md) like any other. It asks for these operations, one after the other, and joins their answers. All are [safe reads](security.md#classes): they return names, counts, versions, commits, the codes of this page and [the command that removes a key](credentials.md#removing-a-key), and never a value that they read.

| Operation | Arguments | What it returns besides its checks |
| --- | --- | --- |
| `doctor.organizations` | None | The organizations |
| `doctor.organization` | `organization` | The names of its repositories |
| `doctor.repository` | `organization`, `repository` | Whether it uses Codeman, and which providers |
| `doctor.backend` | None | Nothing |
| `doctor.provider` | `service`: `openrouter`, `runpod` or `salad` | Nothing |
| `doctor.pools` | None | Nothing |

- **`service`.** Every operation but `doctor.pools` also names the service that it calls, as [`service.check`](credentials.md#connecting) does: `github`, `google` or the provider.
- **Names.** `organization` and `repository` must be ones that GitHub listed in the last 15 minutes, for this sign-in. Any other is refused, before any call.
- **What is kept.** `doctor.backend`, `doctor.provider` and `doctor.pools` use what was read of the repositories. The broker keeps what they need in memory, for 15 minutes, until it locks or another account is connected.
- **Calls.** Each is a `GET`, except the read of the project's policy, which Google serves [only as a `POST`](broker.md#network).
- **Google's token.** It has [scopes](credentials.md#scopes) of its own, which no other operation asks for. One token serves every check of `doctor.backend`, `google.keys` included.

Each check, its answers and its sentences are in `src/operator/doctor/catalogue.json`, for every interface, in English and Portuguese of Brazil. The CLI uses the English. It names each page by its path in this repository, and `src/operator/documentation.ts` makes the address that is shown.
