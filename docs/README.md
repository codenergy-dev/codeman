# Codeman's documentation

Codeman is a GitHub Action that lets an AI agent work on your issues and pull requests, but asks you to make the important decisions first ([what Codeman is](../README.md)).

New to Codeman? Read the [README](../README.md), then follow [Installation](installation/setup.md).

## Get started

| Page | Read it to … |
| --- | --- |
| [Installation](installation/setup.md) | Set up Codeman on a repository, then try a task |
| [Self-hosted inference on Runpod](installation/runpod.md) | Serve models on GPUs you rent from Runpod |
| [Self-hosted inference on Salad](installation/salad.md) | Serve models on consumer GPUs you rent by the hour from Salad |
| [Shared settings](installation/shared-settings.md) | Give every repository of an organization the same settings |
| [A pool of organizations](installation/pool.md) | Let several organizations share one GPU account and pods |
| [Mixing providers](installation/mixing-providers.md) | Use different providers and models for different stages |
| [Glossary](glossary.md) | Look up the one meaning of each term |

## Work with tasks

| Page | Read it to … |
| --- | --- |
| [Task lifecycle](tasks/lifecycle.md) | Follow a task's state labels, and unblock a blocked task |
| [The pipeline](tasks/pipeline.md) | Know the nodes of `codeman-task.yml`, where each task resumes, and what you may change |
| [Stages](tasks/stages.md) | Know what each stage does, and how routing chooses them |
| [Stage instructions](tasks/stage-instructions.md) | Override, extend or add stages, with their instructions and contracts |
| [Teams](tasks/teams.md) | Run several stages at once, media stages included, each by its own agent, with a merge agent and a chat between them |
| [The docs stage](tasks/docs-stage.md) | Check and fix the documentation each task changes or affects, before review |
| [Preview](tasks/preview.md) | Present each task's finished work with screenshots, recordings or explanatory images, shown in the issue |
| [Generator tools](tasks/generator-tools.md) | Know the tools an agent gets when a generator serves its stage, and where their files go |
| [Media stages](tasks/media-stages.md) | Make images, videos, speech, music and 3D models with the `image`, `video`, `audio` and `model-3d` stages, with generator tools or without |
| [The assets stage](tasks/assets-stage.md) | Make and refine media of any kind, in the formats used across fields, with generator tools or by other means |
| [Checks and hooks](tasks/checks-and-hooks.md) | Check a task without an LLM, skip nodes with `when`, resolve conflicts with a real merge, and run the repository's commands around an agent |
| [Commands](tasks/commands.md) | Steer a task with `/codeman` commands |
| [Comments](tasks/comments.md) | Read the status, decisions and run comments |
| [Attachments](tasks/attachments.md) | Give the agent files, such as CSV data, by attaching them to the issue or linking a release |

## Configure

| Page | Read it to … |
| --- | --- |
| [Settings](settings/reference.md) | Find every setting, its layers, and the file's format |
| [Providers](settings/providers.md) | Choose a provider, with its settings, secrets, cost and generators |
| [Profiles](settings/profiles.md) | Give some agent runs another provider, model or settings, and their agents generator tools, with groups |
| [Provider settings across layers](settings/provider-settings-across-layers.md) | Know what a change of provider keeps |
| [Pod engines](settings/pod-engines.md) | Choose Ollama or vLLM, and tune what both share |
| [Ollama settings](settings/ollama.md) | Tune a pod's Ollama server, and its GPU fit |
| [vLLM settings](settings/vllm.md) | Tune a pod's vLLM server, its tool calls and fit |

## Costs

| Page | Read it to … |
| --- | --- |
| [Budget](budget/budget.md) | Set the task's, the month's and the organization's budgets |
| [Spend](budget/spend.md) | Read the spend table, and how GPU time counts |

## Operate

| Page | Read it to … |
| --- | --- |
| [Backend maintenance](installation/backend-maintenance.md) | Read, change, stop or restore the backend's Google Cloud setup |
| [Upgrading](installation/upgrading.md) | Move to a newer commit of Codeman safely |

## Security

| Page | Read it to … |
| --- | --- |
| [Security](security/overview.md) | Judge whether Codeman is safe for your repository |
| [Secrets](security/secrets.md) | See where each credential goes, and why it is safe |
| [Risks](security/risks.md) | Know the real risks, and how to protect against each |
| [Forks](security/forks.md) | Know what a fork gets, and what to set |
| [Release policy](security/release-policy.md) | Know what is checked before a pod runs an engine's release, and what a block means |

## Operate from your computer

An app and a CLI that check, from your own computer, how Codeman is set up. The CLI connects the services, and `codeman doctor` checks the whole setup. The app is only partly built, and no release of it exists.

| Page | Read it to … |
| --- | --- |
| [The operator's security](operator/security.md) | Know what the app and the CLI protect, what they do not, and what each operation asks of you |
| [The CLI](operator/cli.md) | Start `codeman`, connect each service, and use its commands in a script |
| [Doctor](operator/doctor.md) | Find what is wrong in a setup, know what each check reads, and what none can see |
| [The vault](operator/vault.md) | Know the encrypted file that holds the credentials, and its password |
| [The broker](operator/broker.md) | Know the process that opens the vault, and when it locks |
| [What operations return](operator/results.md) | Know how answers are kept free of credentials, and what the log keeps |
| [Sensitive fields](operator/sensitive-fields.md) | Find the fields of the services' answers that are never returned, and why |
| [The operator's credentials](operator/credentials.md) | Know what is stored for each service, and how to revoke it |
| [The Mac app](operator/mac-app.md) | Know how the app differs from a clone, and what of it is built |
| [Building the Mac app](operator/mac-app-build.md) | Build the app from a clone, see its screens, test it, and change its Node.js or its icons |
| [Trials of the Mac app](operator/mac-app-trials.md) | Know what the app's design relies on that is not proven yet |
| [Requirements](operator/requirements.md) | Find the checkable requirements the tests refer to |

## How it works

| Page | Read it to … |
| --- | --- |
| [Runs and jobs](runs/runs-and-jobs.md) | Know what starts a run, and what each job does |
| [Batches across repositories](runs/batches.md) | See how several repositories' tasks share one pod |
| [The agent](runs/agent.md) | Know the agent's sandbox, rules and output |
| [What the agent may change](runs/changes.md) | Know which changes Codeman commits, and how workflows land |
| [OpenRouter](inference/openrouter.md) | See how each agent run gets its own capped key, and what OpenRouter's generators cost and keep |
| [Self-hosted inference](inference/self-hosted.md) | Compare pods and Serverless, and meet the gateway |
| [Pods](inference/pods.md) | See how pods are shared, held and ended |
| [The generator server](inference/generator-server.md) | Know how a pod serves its generators: the server's families, routes, jobs and limits |
| [Serverless](inference/serverless.md) | Check an endpoint, and see how runs split its cost |
| [Backend](backend/backend.md) | Know what Firestore holds, and how jobs reach it |
| [Data layout](backend/data-layout.md) | Find each collection, its writers, readers and fields |

## Contribute

| Page | Read it to … |
| --- | --- |
| [Development](development/guide.md) | Build, test and release Codeman, and pin what its pods run |
| [Writing the docs](development/documentation.md) | Shape a page, and keep its links and anchors |
| [Platforms](development/platforms.md) | Add a platform or runtime behind Codeman's interfaces |
| [Dependencies](development/dependencies.md) | See what Codeman depends on, why, and the audits |
| [The generator server's tests](development/generator-server.md) | Run the generator server's unit tests, and its spot tests on CPU in Docker |
| [Running Actions locally](development/local-actions.md) | Run the tests that need GitHub's runner, on your machine |
| [The end-to-end suite](development/e2e/suite.md) | Run a task from a labeled issue to its end against local fakes, and read a failure |
| [Writing e2e scenarios](development/e2e/scenarios.md) | Write a scenario: its world, the agent's script, actions and checks |
| [The e2e fakes](development/e2e/fakes.md) | Know what each fake stands for, its control API, the scripted model and the tee |
| [The OpenRouter check](development/e2e/openrouter-check.md) | Generate real media on OpenRouter under a capped key, and record what its pages leave unsaid |

Two directories stay in the repository and are not published on the site:

- `docs/plans/` holds one plan per piece of work, with its decisions: the project's history. The [Firestore backend plan](plans/2026-10-07-firestore-backend.md) is one example.
- `docs/web/` holds the pages of the third-party services Codeman relies on. Each one names the tool that fetched it, such as [Fetch Markdown](web/tools/fetch-markdown.md).
