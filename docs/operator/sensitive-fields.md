# Sensitive fields

This page lists the fields of the services' answers that hold a credential, or may hold one. They are the second of [the four layers](results.md#the-four-layers) that keep credentials out of what an [operation](../glossary.md#operation) returns.

- **What happens to them.** An operation may declare such a field only to say whether it exists. Its value comes out as `[hidden]`, and the broker does not start with an operation that declares it in another form.
- **By name.** The name counts in any spelling, `accessToken` or `access-token`, and whichever service it came from. A field that an operation returns under a new name is not seen here; the next layers look at its value.
- **What it covers.** The answers that the operator reads: those behind [connecting and checking each service](credentials.md), and those that [`doctor`](doctor.md) reads. An operation that reads another answer adds its fields here and in `src/operator/sensitive-fields.ts`; a test compares the two.

## GitHub

| Field | Page | Why |
| --- | --- | --- |
| `access_token` | [Generating a user access token for a GitHub App](../web/github/generating-a-user-access-token-for-a-github-app.md) | The token of a person's sign-in |
| `refresh_token` | [Generating a user access token for a GitHub App](../web/github/generating-a-user-access-token-for-a-github-app.md) | It gives new user access tokens for six months |
| `device_code` | [Generating a user access token for a GitHub App](../web/github/generating-a-user-access-token-for-a-github-app.md) | Whoever has it gets the tokens of a sign-in with a code |
| `client_secret` | [REST API endpoints for GitHub Apps](../web/github/rest-api-endpoints-for-github-apps.md) | The secret of an App just registered |
| `webhook_secret` | [REST API endpoints for GitHub Apps](../web/github/rest-api-endpoints-for-github-apps.md) | The same answer: it signs the App's webhooks |
| `pem` | [REST API endpoints for GitHub Apps](../web/github/rest-api-endpoints-for-github-apps.md) | The same answer: the App's private key |
| `temp_clone_token` | [REST API endpoints for GitHub App installations](../web/github/rest-api-endpoints-for-github-app-installations.md) | A repository of an installation may have it. The page only names it, and its name says what it is |
| `download_url` | [REST API endpoints for repository contents](../web/github/rest-api-endpoints-for-repository-contents.md) | The address of a file. GitHub says that it expires and is to be used once, so it opens the file by itself |

## Google Cloud

| Field | Page | Why |
| --- | --- | --- |
| `access_token` | [Method: token](../web/google-cloud/method-token.md) | The federated token that Google's Security Token Service gives |
| `access_boundary_session_key` | [Method: token](../web/google-cloud/method-token.md) | It makes tokens on the client's side |
| `accessToken` | [Method: projects.serviceAccounts.generateAccessToken](../web/google-cloud/method-projects-serviceaccounts-generateaccesstoken.md) | The service account's token |

## OpenRouter

| Field | Page | Why |
| --- | --- | --- |
| `key` | [Create a new API key](../web/openrouter/create-a-new-api-key.md) | A new key, which OpenRouter shows once |
| `label` | [Get current API key](../web/openrouter/get-current-api-key.md) | The start and the end of the key itself |

## Runpod

| Field | Page | Why |
| --- | --- | --- |
| `env` | [Get a pod](../web/runpod/get-a-pod.md) | A pod's or an endpoint's environment, where Codeman and others put keys. Runpod adds a key of its own, `RUNPOD_API_KEY` ([environment variables](../web/runpod/environment-variables.md)) |

## Salad

| Field | Page | Why |
| --- | --- | --- |
| `environment_variables` | [Get Container Group](../web/salad/get-container-group.md) | A container's environment, as above |
| `api_token` | [Get Container Group](../web/salad/get-container-group.md) | The key of a log service, Axiom |
| `api_key` | [Get Container Group](../web/salad/get-container-group.md) | The key of a log service, Datadog |
| `ingestion_key` | [Get Container Group](../web/salad/get-container-group.md) | The key of a log service, New Relic |
| `token` | [Get Container Group](../web/salad/get-container-group.md) | The key of a log service, Splunk |
| `password` | [Get Container Group](../web/salad/get-container-group.md) | Of the server that receives logs |
| `headers` | [Get Container Group](../web/salad/get-container-group.md) | Of requests to a server that receives logs, or of a probe: the usual place of a key |

## Read, and not in the table

| What is read | Why no field of it is here |
| --- | --- |
| Actions secrets | GitHub returns their names and dates, and [never a value](../web/github/rest-api-endpoints-for-github-actions-secrets.md) |
| Actions variables | GitHub [calls what they hold non-sensitive](../web/github/variables.md). Someone may still put a credential in one, so the last two layers look at each `value` |
| [The Apps of an organization](../web/github/rest-api-endpoints-for-organizations.md) | Their IDs, permissions and addresses. A token of an installation is made elsewhere, and only by its App |
| [What a comparison of commits says](../web/github/rest-api-endpoints-for-commits.md) | Commits of Codeman's own repository, which is public |
| [The credits of an account](../web/openrouter/get-remaining-credits.md) | Two amounts. `doctor` returns neither |
| The contents of a workflow file | `content` is the file in base64, and no field of its own. A file should have no credential, and the last two layers look at what is returned of it |
| [The database](../web/google-cloud/rest-resource-projects-databases.md), and [its documents](../web/google-cloud/rest-resource-projects-databases-documents.md) | The database's page describes no credential. A document's fields are Codeman's own |
| [The identity pool](../web/google-cloud/rest-resource-projects-locations-workloadidentitypools.md) and [its providers](../web/google-cloud/rest-resource-projects-locations-workloadidentitypools-providers.md) | A provider's `jwksJson` holds public keys |
| [The database's rules](../web/firebase/rest-resource-projects-rulesets.md) | Their source, which is in Codeman's repository |
| [The project's policy](../web/google-cloud/policy.md) | Roles, members and conditions |
