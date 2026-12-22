# The agent

This page says how the `agent` job isolates the agent, which rules the agent gets, and what it must report.

## Agent sandbox

The agent reads text that may be hostile (see [security](../security/risks.md)) and runs shell commands. It runs in a [sandbox](../glossary.md#sandbox): as `codeman-agent`, a user without `sudo`, on a copy of the checkout in that user's home, in a [jail](#the-jail) where the rest of the machine is read-only.

> [!IMPORTANT]
> The sandbox protects credentials and the runner's files, not the network. The agent can reach any host, and read what the runner image has.

| The agent can | The agent cannot |
| --- | --- |
| Use what the runner image has, and what earlier steps of the job set up | Read the runner's processes, so it cannot reach the job's tokens or the secrets of other steps |
| Reach the network | Use `sudo`, or the `docker` group, which it is not in |
| Use its own credential, through its environment | Read the runner's home, which holds the job's temporary files |
| Write in its copy of the checkout, in its home, and in its own `/tmp`, `/var/tmp` and `/dev/shm` | See a Serverless endpoint's key, which stays in Codeman's step, outside the sandbox |
| | Leave work running after the [seal](#sealing) |
| | Change a program or a file that runs outside the sandbox: those Codeman runs, and those the job's later steps run |

```mermaid
flowchart LR
  user["Create codeman-agent,<br/>close the runner's home"] --> copy["Copy the checkout,<br/>without .codeman/action"]
  copy --> files["Write the task file, the rules,<br/>workflow results, attachments"]
  files --> run["Run the harness in the jail,<br/>up to agent-minutes"]
  run -.->|"80% of the time or budget"| notice["Notice: interrupt,<br/>resume the session"]
  notice -.-> run
  run --> late{"Out of time, or at the budget reserve,<br/>in a routed stage?"}
  late -->|no| check{"Output invalid,<br/>2 minutes and budget left?"}
  check -->|yes| fix["Resume the session once,<br/>with the problems"]
  check -->|no| seal["Seal the sandbox"]
  late -->|yes| wrap["Wrap-up: resume the session,<br/>up to wrap-up-minutes"]
  wrap --> seal
  fix --> seal
  seal --> collect["Collect the changes"]
  collect --> upload["Upload codeman-result"]
```

### Before the agent runs

- Codeman runs each program it needs by its path in `/usr/bin`, `/usr/sbin`, `/bin` or `/sbin`, after checking that only root can change it. Root must own the file and every directory on the way to it, links followed, and no other user may write any of them.
- Codeman never runs a program by a name looked up in the job's `PATH`, whose directories GitHub's images leave writable by every user. A runner that lacks a program fails, naming it, before the run reaches its model.
- `codeman-agent`'s login shell is `/usr/sbin/nologin`, so a login, such as through `sshd`, runs no command for it.
- The runner's home is closed to other users before the agent starts.
- The agent's environment is rebuilt from an allowlist: its own `HOME` and XDG directories, `TMPDIR` set to `/tmp` (outside its working tree, for scratch work), the job's `PATH` without entries in the runner's home, and the harness's variables.
- Nothing else from the runner passes, including what `sudo`'s PAM session adds from `/etc/environment`.
- Its credential is the run's OpenRouter key, or its token for a self-hosted gateway. It reaches the agent only through its environment, and it is the only credential the agent holds.

### What the runner needs

The `agent` job runs on the `runner` input of its node, which Codeman's `stage.yml` takes, `ubuntu-26.04` by default; the jobs that hold keys always run on `ubuntu-26.04`. A pipeline may name another label, such as `ubuntu-26.04-arm` or a self-hosted runner's. The job's first Codeman step, `check-runner`, checks that the runner can hold the jail, and fails at once, naming each prerequisite it lacks ([`src/steps/runner.ts`](../../src/steps/runner.ts)):

| The jail needs | Why |
| --- | --- |
| Linux | Namespaces, `setpriv`, `useradd` |
| Each program Codeman runs (`sudo`, `useradd`, `unshare`, `mount`, `setpriv`, `bash`, `git` and the others of `REQUIRED_PROGRAMS` in [`src/sandbox.ts`](../../src/sandbox.ts)) in `/usr/bin`, `/usr/sbin`, `/bin` or `/sbin`, owned by root and writable only by it | Codeman runs nothing from the job's `PATH` ([before the agent runs](#before-the-agent-runs)) |
| `sudo` without a password for the runner's user, including `useradd` | Codeman creates `codeman-agent`, and builds the jail as root |
| New mount, PID and IPC namespaces as root, with mounts inside them | [The jail](#the-jail). A container runner needs `SYS_ADMIN`, and seccomp and AppArmor that allow it |

> [!WARNING]
> A runner other than GitHub's hosted ones is yours to secure. A self-hosted or persistent runner keeps what a job leaves on it: the agent's user and home, files in `/tmp` and the tool cache, and anything a step installed, for the next job, the agent's included. Other work on the same machine runs next to the agent, and next to the job's secrets. GitHub's hosted runners give each job a new machine. Codeman's sandbox is reviewed on GitHub's Ubuntu 26.04 images only ([review](../plans/2026-11-05-review-codeman-on-ubuntu-26-04.md)).

### The repository's setup action

When the agent needs tools the runner image lacks, the pipeline names a composite action of the repository's own in the `setup` input of the nodes that need it, such as `.github/actions/codeman-setup`. The `agent` job then, before Codeman's agent step:

1. checks the action's folder out from the run's commit, which is the default branch's, never from the task branch, with a sparse checkout;
2. copies it to `.codeman/setup`, and runs it with `uses: ./.codeman/setup`;
3. removes it, so it stays out of the agent's copy.

It runs as the runner's user, outside the jail, next to the job's secrets, as the steps a repository added to the `agent` job before version 6 did. The agent gets the job's `PATH`, so the tools it installs on the `PATH` reach the agent ([before the agent runs](#before-the-agent-runs)); tools installed in the runner's home do not.

- **Codeman protects its folder.** `apply` drops every change the agent makes under it, whatever `.codemanignore` says, and the agent's prompt says so ([change policy](changes.md#change-policy)).
- **What it runs is yours.** Make it install tools only, such as `actions/setup-node` pinned to a full commit SHA. Never run the repository's code in it (`npm ci`, `make`, tests): that code may be the agent's ([risk 3](../security/risks.md#3-jobs-of-the-repositorys-own-run-outside-the-sandbox)).

### The repository's hooks

A stage node's `before` and `after` hooks are the repository's commands ([hooks](../tasks/checks-and-hooks.md#hooks)). They run in the same jail as the agent, as `codeman-agent`, in its working copy, with its environment: never as the runner's user, and never next to a secret. A `run` check node runs its command the same way, in a job of its own with no secret.

- `before` hooks run before the agent's first session; their exit codes and the end of their output go into its task file, quoted as untrusted.
- `after` hooks run after each session that ends with time left; their failures feed the [fix pass](#the-fix-pass).
- Their time comes out of the agent's minutes.

For the `resolve-conflicts` stage, Codeman starts the merge of the default branch in the trusted checkout before the agent's copy is made, with no hooks and no outside git configuration, then puts the checkout back ([how the merge is made](../tasks/checks-and-hooks.md#how-the-merge-is-made)).

### What the agent gets besides the checkout

Codeman's step downloads these with the job's `GITHUB_TOKEN`, before the agent starts, and copies them into the agent's copy, under `.codeman/`, which is never collected:

| Directory | What | Where it is described |
| --- | --- | --- |
| `.codeman/results/` | The results of the workflows the agent asked for | [Results](changes.md#results) |
| `.codeman/attachments/` | The files maintainers attached to the issue, its comments and reviews, and the release assets they linked, with archives extracted, and an index | [Attachments](../tasks/attachments.md) |

Archives are extracted by Codeman's own code, which writes only regular files inside their directory ([archives](../tasks/attachments.md#archives)). The agent never sees the token.

### The jail

Each harness run, the fix pass included, runs in new mount, PID and IPC namespaces. GitHub's Ubuntu images leave `/opt`, `/usr/share` and `/usr/local/bin` writable by every user, ahead of `/usr/bin` on the `PATH` ([`configure-system.sh`](../web/github/runner-images-configure-system-sh-at-82d1b86.md), [`install-nodejs.sh`](../web/github/runner-images-install-nodejs-sh-at-82d1b86.md)). The jail keeps the agent from planting programs there, without changing them for anyone else.

```mermaid
flowchart LR
  step["Codeman's step"] -->|"sudo unshare"| setup["As root, in new namespaces:<br/>every mount read-only,<br/>new /proc, /tmp, /var/tmp, /dev/shm,<br/>the agent's home writable"]
  setup -->|"setpriv, no_new_privs"| agent["As codeman-agent:<br/>the harness"]
```

| In the jail | Agent's access |
| --- | --- |
| Every mount of the runner, such as `/`, `/opt`, `/usr/local/bin`, `/run` | Read-only |
| `/home/codeman-agent`, with its copy of the checkout | Read and write, `nosuid`, `nodev` |
| `/tmp`, `/var/tmp`, `/dev/shm` | Its own, empty at the start, gone at the end |
| `/proc` | Its own processes only |
| `/run/dbus`, where the runner has a system bus | Hidden by an empty directory |
| The network | Shared with the runner, so it reaches its model and a Serverless gateway on the loopback |

- Codeman sets the jail up with `unshare`, `mount`, `findmnt` and `setpriv` from Ubuntu's `util-linux`, by their trusted paths. If a mount cannot be made read-only, the agent does not start.
- The jail's mounts leave the runner's `/run/mount/utab` alone (`mount -n`): they are not the runner's, and libmount could not rewrite that file once `/run` is read-only ([libmount](../web/ubuntu/util-linux-2-39-3-9ubuntu6-6-source-package.md)).
- The harness runs as `codeman-agent`, with no capability and with `no_new_privs`, so `sudo` and other set-user-ID programs give it nothing.
- A user namespace gives the agent nothing either. Ubuntu's AppArmor refuses one to `unshare`; on Ubuntu 26.04 it lets `bwrap` create one, but the jail's mounts stay locked inside it: none can be unmounted to reveal what the jail hides, nor made writable. A sandbox test tries both on every CI run ([bwrap's AppArmor profile](../web/ubuntu/etc-apparmor-d-bwrap-userns-restrict-in-apparmor-5-0-2-0ubuntu1-26-04-1-amd64-de.md)).
- When the harness exits, every process left in the jail ends with it. Nothing it started in the background reaches the fix pass.
- The agent installs its tools in its home: a global `npm install` into `/usr/local` fails.
- The harness lets the agent's tools touch, outside its working tree, only `/tmp`, `/var/tmp` and `/dev/shm`, at any depth, so it does its scratch work there and stays on the checkout ([OpenCode's configuration](../development/dependencies.md#agent-harness-opencode)). This keeps the agent focused; it is no boundary, since a harness recognizes paths only in some commands. The jail is the boundary.
- A [team's](../tasks/teams.md) agents each run as their own user, `codeman-member-1` to `codeman-member-N` and `codeman-merge`, in their own jail and home, mode 700. Each jail also binds, read-only, the agent's own chat socket at `/run/codeman-team/jail/chat.sock` and the integration branch's repository at `/run/codeman-team/jail/integration`, and hides the directory of every agent's socket under an empty tmpfs. Codeman's Node.js and the bridge to its MCP servers are copied to `/opt/codeman/`, which only root writes.
- An agent whose stage a generator serves, a team's or not, also gets its own socket of the [generator tools](../tasks/generator-tools.md) at `/run/codeman-tools/jail/media.sock`, read-only, and the directory of every agent's tools socket is hidden. The tools write their files as the agent, each in a jail of its own.
- The runner's services stay outside the jail and refuse the agent: `sshd` runs no command for it, and `cron` takes no crontab from it. The jail hides the system bus, since a read-only mount still lets a socket be connected to, and polkit lets any user turn lingering on for itself, which would start a systemd manager for the agent outside the jail ([logind's policy](../web/ubuntu/usr-share-polkit-1-actions-org-freedesktop-login1-policy-in-systemd-255-4-1ubunt.md)). Abstract Unix sockets have no file, so the read-only mounts do not reach them; those of GitHub's image, `multipathd`'s and `iscsid`'s, serve a user other than root nothing that changes the runner. A sandbox test tries each route on every CI run.

### Time limit

- The agent has the run's `agent-minutes` ([agent time](../settings/reference.md#agent-time)): 50 by default. Codeman then stops the harness: it sends SIGTERM to every process of `codeman-agent`, then SIGKILL after 10 seconds.
- That time starts when the job writes the task file, which gives the agent its end in UTC.
- The `agent` job's timeout is `agent-minutes` plus `wrap-up-minutes` plus 10 minutes, which `select` computes for each task: the job's own steps fit in those 10.
- The fix pass of the [agent output](#agent-output) gets what is left of that time, and runs only when at least 2 minutes are.
- A routed stage's run that runs out of time, or whose spend reaches its budget reserve, gets a [wrap-up](#wrap-up), of `wrap-up-minutes`.

### The watch

While the agent works, Codeman's step watches the run, outside the sandbox, every 30 seconds:

| What | Where from |
| --- | --- |
| The time left of `agent-minutes` | The job's clock |
| On a pod or Serverless: the run's spend and limit | Its gateway's `GET /run`, with the run's token ([routes](../inference/self-hosted.md#routes)) |
| On OpenRouter: the key's usage and limit | `GET /api/v1/key`, with the run's key ([OpenRouter](../web/openrouter/get-current-api-key.md)) |

- The watch uses the run's own credential, which the agent already holds: the agent gets no new credential, and nothing that changes its limit. The gateway's limit, or the key's, stays the run's hard limit.
- When the spend cannot be read, the watch goes on with the time alone. A gateway from before `GET /run` answers 404, and the job logs it once. OpenRouter may count a key's usage after its requests ([refreshing earlier runs](../inference/openrouter.md#refreshing-earlier-runs)), so its notice may come late.
- On a pod, the run's spend includes the pod's start ([spend](../budget/spend.md#self-hosted-runs)). A run that starts past a threshold gets the notice with its first prompt, or goes straight to the wrap-up.
- Apart from the watch, the step reads each of its pod runs' `GET /run` every minute, from its start to its end, hooks and wrap-up included: the run's [signs of life](../inference/pods.md#signs-of-life), without which its gateway stops it.

### The notice

Once 80% of the time or of the budget is used, whichever comes first, Codeman interrupts the agent once:

1. It stops the harness, as at its time limit, and resumes the same session with the notice. The interruption costs at most the request or tool call in flight, which the agent redoes: OpenCode keeps the session's history ([OpenCode's sessions](../web/opencode/opencode-packages-opencode-src-session-session-ts-at-545f51d.md)).
2. The notice says what runs low, when the agent's time ends in UTC, and when Codeman will wrap up. It asks the agent to finish the step it is on, update the plan's progress notes, and write its output as it is now, then go on.
3. The job logs it as "Notice to the agent".

A harness that cannot resume a session gets no notice. Planning and routing get it too, and write their output as it is.

### Wrap-up

A run stopped by its time or its budget leaves its work wherever it was: half-written edits, scratch files, tests of code that is not there. `apply` commits the working tree whatever it holds, so the wrap-up makes it consistent first.

| Why | When |
| --- | --- |
| Time | At `agent-minutes` |
| Budget | When the run's spend reaches `100 - budget-reserve` percent of its limit: 90% by default ([agent time](../settings/reference.md#agent-time)). The reserve pays for the wrap-up |

1. The agent job stops the harness and resumes the same session, in a new jail, with Codeman's wrap-up prompt. It gets `wrap-up-minutes`: 10 by default.
2. The prompt says why the agent was stopped, and that it must not carry on the task. It reads `git status` and `git diff` for what the run changed.
3. It finishes a half-written change only when a few lines do it, and otherwise undoes it. It removes what does not belong in the commit, updates the plan's `## Progress` section with what is done and what is left, and writes the output with status `partial`.
4. `apply` commits the result, and the task stays in its stage, out of time or out of budget, whatever the wrap-up reports. The run comment says so, with the wrap-up's summary: "The agent ran out of time. A wrap-up left its work consistent, and it is committed.", or "The run's budget ran low. …". Only `blocked` changes that: it blocks the task with the wrap-up's reason.

Review commits nothing, so its wrap-up only reports. It writes `changes` with what it found so far, which sends the task back to code. When it found nothing yet, it writes `partial`, with what it checked and what is left: the task stays in review, and the next review run gets it as notes ([outcomes](../tasks/stages.md#outcomes)).

| When | What happens |
| --- | --- |
| The wrap-up fails, or runs out of its own time | The working tree is committed as it left it, and the run is out of time or budget, as without a wrap-up |
| The run's provider refused its requests for budget, as with `budget-reserve: 0` | No wrap-up, and no fix pass: the run's credential no longer pays for one. The job logs it, the manifest says so, and the run comment says "The run's budget ran out. Its work so far is committed." instead of "The agent did not write output.json." |
| Planning and routing | No wrap-up: a planning or routing run cut short commits nothing. Their reserve does not apply: they spend their whole limit |
| `wrap-up-minutes: 0` | No wrap-up, and the reserve does not apply |
| A harness that cannot resume a session | The wrap-up is a new session, which reads the task file for the stage, the plan and the rules |

The agent's own session, rather than a new one, because it knows what it was doing. The [plan for wrapping up before the budget runs out](../plans/2026-11-27-wrap-up-before-the-budget-runs-out.md) changed this: until then, the wrap-up was a new session, for fear of a context close to full ([decision 4](../plans/2026-10-28-configurable-agent-time-and-wrap-up-after-timeout.md#4-a-fresh-session-or-the-timed-out-one)). A budget wrap-up starts within `agent-minutes`, so the `agent` job's timeout covers it.

### Sealing

When the harness exits or is stopped, and after the fix pass, Codeman seals the sandbox before it collects:

1. It removes the agent's scheduled work: `cron`, `at`, and a systemd user service kept alive by lingering.
2. It locks the account.
3. It kills every process of that user, and checks none survive.
4. It takes the agent's home and working tree away from it: `chown` to root, without following symlinks.

So no process the agent left can change a path while root reads it.

### Collecting

1. Collection first refuses a working tree that is a symbolic link, since the agent owns its home.
2. Codeman finds changes with `git status`, using the original checkout's `.git` against the agent's copy. The agent's `.git` is never used.
3. Git does not enter submodules, whose repositories and configuration the agent controls, so submodules are not collected.
4. Untracked files that the `.gitignore` files of the agent's copy ignore, as the agent left them, are not collected.
5. Codeman copies each changed path only after a check that opens nothing classes it a regular file. So root never follows a link out of the sandbox, or blocks on a named pipe. Changed files are copied without following symlinks.

Only regular files are copied. These are listed as changed without their content:

- symlinks;
- special files, such as named pipes and sockets;
- directories that git lists as one entry, such as a repository the agent cloned or created inside the working tree;
- a path that cannot be copied, so one path never costs the run its result.

`apply` drops them all as not regular files, and the run comment lists them ([change policy](changes.md#change-policy)).

### Codeman's own checkout

The `agent` job puts Codeman's checkout in the workspace, at `.codeman/action`, after the repository's checkout.

- It is left out of the agent's copy and of the changes Codeman collects, wherever the workflow puts it inside the workspace.
- The original, which runs, is in the runner's home, out of the agent's reach.
- No Codeman code runs after the agent in that job: the action has no post step.
- Under `.codeman/`, it would never reach the task branch anyway: `apply` drops every change there ([change policy](changes.md#change-policy)).

## Agent rules

Every [agent run](../glossary.md#agent-run) gets Codeman's working rules: every `##` section of Codeman's own [`AGENTS.md`](../../AGENTS.md), after a short section on applying them without a person to ask. The sections are language, documentation, plans, commits, third-party code, third-party documentation, and decisions.

- They come from Codeman's checkout at [Codeman's commit](../glossary.md#codemans-commit), so they change only when the workflow files pin another.
- The agent job writes them to `.codeman/rules.md` in the agent's copy. The harness loads that file as instructions next to the repository's `AGENTS.md` (OpenCode: the `instructions` setting).
- The repository's files are not changed.

Which rules win:

- The repository's `AGENTS.md` (or `CLAUDE.md`) wins for its own conventions, such as where documentation lives or which language it uses.
- The rules in the task file always hold: plan path and format, output file, protected paths, no secrets.

A section the repository's file already contains is left out: when 60% or more of its three-word sequences appear there, ignoring case and punctuation. So a repository that copied Codeman's `AGENTS.md`, even with edits, does not get it twice. The job's log lists the sections left out.

## Agent output

The agent reports in `.codeman/output.json`.

| Agent run | Reports |
| --- | --- |
| Planning | A summary and decisions |
| Routing | A summary and the route ([routing](../tasks/stages.md#routing)) |
| A routed stage, or one of the repository's own | A status, a summary, a reason, a commit message and decisions, among what its [contract](../tasks/stage-instructions.md#the-contract) allows, and its [declared outputs](../tasks/stage-instructions.md#declared-outputs) |

What it writes there ends up in comments on GitHub, which hold at most 65,536 characters, so each text has a limit; see [settings](../settings/reference.md).

| Limit | The agent is told | Codeman accepts |
| --- | --- | --- |
| Each text | Its limit, as a target | Up to twice its limit |
| The commit message | 1,000 characters, as a target | Up to twice that |
| Decisions per output | `max-decisions`, as a limit | The same: counts have no margin |
| Options per decision | 2 to `max-options`, as a limit | The same |
| All decisions of one output together: titles, questions and labels | 25,000 characters, as a target | 50,000 characters |

The agent is told the texts' sizes as targets, and not to count characters nor to rewrite its output only to shorten a text: Codeman asks for a shorter one when a text is far too long ([the fix pass](#the-fix-pass)). Told as hard limits, agents measured their texts with scripts and rewrote them, minutes at a time on a slow model, to trim texts Codeman would accept.

The margin is not told to the agent: LLMs count characters poorly, and a text a little too long is not worth losing a run.

### The fix pass

When the harness exits, the agent job checks the agent's work as `apply` will, and continues the agent's session with what it found: its output's problems, the changes Codeman would drop, the [`after` hooks](../tasks/checks-and-hooks.md#hooks) that fail and, for `resolve-conflicts`, the conflicted paths that still hold markers, in one prompt.

1. **The output.** The job reads the file as the agent, while the sandbox is still live. If the output is missing or invalid, or a text would be cut, the prompt gives the problems. It gives each text that is too long with its length and its target, and asks the agent to shorten it to about that target.
2. **The changes.** In web, design, code, test and any stage whose changes are committed, the job lists the agent's changes and checks them with the [change policy](changes.md#change-policy) of the task's stage. The prompt names each change that would be dropped, with its reason, or says that a run over `max-files` would commit nothing.
3. For each dropped change, the agent moves the work to a path Codeman commits, or undoes it. When neither works, as for a workflow under protected paths, it says in its output what a maintainer must do. It then corrects its summary, the plan's progress notes and any doc that mentions the change.
4. The job logs what it asks for, under "Asking the agent to fix its work".
5. It does so only when the harness did not run out of time nor reach the budget reserve, its provider still serves it, and at least two minutes of the agent's time are left. A fix pass that reaches the reserve goes to the wrap-up.
6. A fix that fails or runs out of time leaves the outcome before it.
7. The output and the changes get one pass, the first. While `after` hooks fail, the job asks again, up to the node's `after-attempts` passes; the hooks run after each pass.

`apply` decides again from what is collected after the [seal](#sealing): the fix pass only informs the agent. It validates the output again. A text still longer than twice its limit is cut, and the run comment lists it under Problems. Any other problem blocks the task.

The sandbox is live while the job lists the changes, so nothing of it runs as root:

- `git status` and `find` run as the agent, outside the jail, with no configuration but their command line's. Neither reads the agent's home, where a filter or a monitor would run the agent's code outside the jail.
- Git compares the working tree with a baseline of the checkout, which root writes before the agent runs, under `/opt/codeman/`, readable by the agent's group alone: the checkout's index and `info/exclude`, with no configuration, objects or hooks. The checkout's own `.git` is out of the agent's reach, and its configuration may hold the job's credentials. The job removes the baseline after the fix pass.
- Like [collecting](#collecting), the listing never enters submodules and leaves `.codeman/` out. A path the agent swaps meanwhile only changes what the agent is told.

