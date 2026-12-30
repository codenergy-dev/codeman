import { docsAddress } from "./documentation.ts";
import { ServiceError } from "./errors.ts";
import type { Form } from "./forms.ts";
import {
  appAddress,
  CLIENT_ID,
  installAddress,
  LOGIN,
  type OwnerKind,
  pairIn,
  type Started,
  USER_CODE,
  unfinishedRegistration,
} from "./github.ts";
import { DISCARDED, discarding, GOOGLE_NAMES, heldKeys, type KeyOfProject } from "./google.ts";
import { ADDRESS, COMMAND, removalOf } from "./google-setup.ts";
import type { Argument, Arguments, Context, Fact, Operation } from "./operations.ts";
import { checkKey, KEY_PERMISSIONS, type ProviderName, refuseForeignKey } from "./provider-keys.ts";
import { Refusal } from "./refusal.ts";
import { SERVICES, type ServiceName, TITLES } from "./service-names.ts";
import { belongs, fullName } from "./services.ts";
import type { VaultContents } from "./vault.ts";

/**
 * Connecting the services, and saying how each is. One operation takes different arguments for
 * each service, so it has one declaration for each, told apart by `service` and `how`. See
 * docs/operator/credentials.md#connecting.
 */

const only = (value: string): Argument => ({ form: { type: "choice", of: [value] } });
const TIME: Form = { type: "text", max: 24 };
const PROBLEM: Form = { type: "text", max: 1000 };
/** A name that a person chose at the service, or that the service gave. */
const ACCOUNT: Form = { type: "untrusted", kind: "name", pattern: /[A-Za-z0-9_-]+/ };
const PROJECT: Form = { type: "text", max: 30, pattern: /[a-z][a-z0-9-]{4,28}[a-z0-9]/ };
const PROJECT_NUMBER: Form = { type: "text", max: 20, pattern: /[1-9][0-9]{5,19}/ };
const ORGANIZATION: Form = { type: "text", max: 63, pattern: /[a-z][a-z0-9-]{0,61}[a-z0-9]/ };
const GITHUB_NAME: Form = { type: "text", max: 100, pattern: LOGIN };
const KEY: Argument = {
  form: { type: "text", max: 500, pattern: /[\x21-\x7e]{24,500}/ },
  secret: true,
};

/** What the person does next, outside the operator. The code lets an interface translate it. */
const ADVICE: Form = {
  type: "list",
  of: {
    type: "object",
    fields: {
      code: { type: "text", max: 40, pattern: /[a-z][a-z-]*/ },
      text: { type: "text", max: 1000 },
      /** What does it, when it is a command to paste in a shell, and where its script is read. */
      command: { ...COMMAND, optional: true },
      source: { ...ADDRESS, optional: true },
    },
  },
  max: 5,
};
interface Advice {
  readonly code: string;
  readonly text: string;
  readonly command?: string;
  readonly source?: string;
}

const STARTED = {
  address: ADDRESS,
  until: TIME,
  code: { type: "text", max: 9, pattern: USER_CODE, optional: true },
  advice: ADVICE,
} as const;

type Verb = "connect" | "replace";

const SHARED_SALAD_KEY = `If Codeman's jobs use this Salad user too, its key is also theirs: changing it at Salad stops their new runs once the earlier key ends, and ends the runs in progress. Follow ${docsAddress("docs/operator/credentials.md#sharing-the-jobs-user")} to change it without that.`;
const COPY_SALAD_KEY =
  "Copy the current key from Salad's portal. Do not choose Change API Key there: it would end the key that Codeman's jobs may use.";

/** What is still to do at a service to end the access, once the vault has forgotten it. */
function leftAt(service: ServiceName, contents: VaultContents): Advice[] {
  const { credentials, settings } = contents;
  switch (service) {
    case "github": {
      const { app, registering } = githubNames(settings);
      const address = appAddress(contents);
      return [
        {
          code: "revoke-github",
          text: "On GitHub, open https://github.com/settings/apps/authorizations (Settings, Applications, Authorized GitHub Apps) and revoke the operator App. The broker also asks GitHub to end the tokens, and GitHub does not confirm it.",
        },
        ...(address && credentials["github.client-secret"]
          ? [
              {
                code: "delete-github-app",
                text: `The vault forgets the App's client secret, so it cannot sign in to the App ${app} through the browser again. If nobody else uses the App, open ${address}/advanced and choose Delete GitHub App.`,
              },
            ]
          : []),
        ...(registering
          ? [{ code: "delete-unfinished-app", text: unfinishedRegistration(registering) }]
          : []),
      ];
    }
    case "google":
      return googleKeysOf(contents).map(([project, kids]) => removeGoogleKeys(project, kids));
    case "openrouter":
      return [
        {
          code: "delete-openrouter-key",
          text: "The key works until you delete it in OpenRouter's settings.",
        },
      ];
    case "runpod":
      return [
        {
          code: "delete-runpod-key",
          text: "The key works until you disable or delete it in Runpod's console.",
        },
      ];
    case "salad":
      return [
        {
          code: "change-salad-key",
          text: "The key works until it is changed at Salad. If the Salad user is the operator's own, choose Change API Key there, with the earlier key ending Now.",
        },
        { code: "shared-salad-key", text: SHARED_SALAD_KEY },
      ];
  }
}

/** The keys that the vault holds, by project: the unfinished one may be in another. */
function googleKeysOf(contents: VaultContents): [project: string, kids: string[]][] {
  const { used, next } = heldKeys(contents);
  const keys = [used, next].filter((one) => one !== undefined);
  return [...Map.groupBy(keys, ({ project }) => project)].map(([project, some]) => [
    project,
    some.map(({ kid }) => kid),
  ]);
}

const stillAccepted = (project: string, kids: readonly string[]) =>
  `Google still accepts the vault's key, ${kids.join(" and ")}, until an owner of the project ${project} removes it from the provider ${GOOGLE_NAMES.provider} of the identity pool ${GOOGLE_NAMES.pool}.`;

/** What an owner runs to end keys that the vault gave up, or is about to. */
function removeGoogleKeys(project: string, kids: readonly string[], first = ""): Advice {
  return {
    code: "remove-google-key",
    text: `${first}${stillAccepted(project, kids)} The command does that: open https://shell.cloud.google.com as an owner, and paste it there. It downloads the setup script, checks it, and once you agree it removes only what is named here. It changes nothing else, and says so if that is already gone. Read the script at its address first.`,
    ...removalOf(project, kids),
  };
}

function githubNames(settings: Readonly<Record<string, string>>) {
  return {
    app: settings["github.app"],
    registering: settings["github.registering"],
  };
}

/** Whether the vault can use a service, whatever else it holds of it. */
function isConnected(service: ServiceName, contents: VaultContents): boolean {
  if (service === "github") return pairIn(contents) !== undefined;
  return contents.credentials[service === "google" ? "google.key" : service] !== undefined;
}

function isKnown(service: ServiceName, { credentials, settings }: VaultContents): boolean {
  return [...Object.keys(credentials), ...Object.keys(settings)].some(
    // The IDs of the keys that it gave up stay, and give access to nothing.
    (name) => belongs(service, name) && name !== DISCARDED,
  );
}

/**
 * The first fact of every declaration: what happens in the vault. Reading it refuses the wrong
 * verb, before the person confirms anything.
 */
function inVault(service: ServiceName, verb: Verb, text: string): Fact {
  return {
    name: "vault",
    read: ({ vault }) => {
      const connected = isConnected(service, vault.contents);
      if (connected === (verb === "connect")) {
        throw new Refusal(
          "failed",
          connected
            ? `${TITLES[service]} is connected already. Use service.replace, or disconnect it first.`
            : `${TITLES[service]} is not connected, so there is nothing to replace. Use service.connect.`,
        );
      }
      return text;
    },
  };
}

const says = (name: string, text: string): Fact => ({ name, read: () => text });

function started({ address, until, code }: Started, advice: Advice[]) {
  return { address, until, ...(code === undefined ? {} : { code }), advice };
}

const CHECK_ACCOUNT: Advice = {
  code: "check-account",
  text: "Then ask for the state of GitHub, and check that the account signed in is yours. If it is another, disconnect GitHub.",
};

const REGISTER: Operation = {
  name: "service.connect",
  class: "write",
  arguments: {
    service: only("github"),
    how: only("register"),
    owner: { form: GITHUB_NAME },
    kind: { form: { type: "choice", of: ["organization", "user"] } },
    pool: { form: { type: "boolean" } },
  },
  facts: [
    {
      name: "vault",
      read: ({ vault }) => {
        if (vault.contents.settings["github.client-id"] !== undefined) {
          throw new Refusal(
            "failed",
            "The vault has an operator App already. To register another, disconnect GitHub first.",
          );
        }
        return "it will hold the App's client secret, and not its private key";
      },
    },
    says("permission", "reads only, and code is among what it reads"),
    {
      name: "earlier",
      read: ({ vault }) => {
        const { registering } = githubNames(vault.contents.settings);
        return registering ? unfinishedRegistration(registering) : "none";
      },
    },
  ],
  returns: STARTED,
  target: { service: "service", within: "owner" },
  run: async (context, args) =>
    started(
      await context.services.github.register(context, {
        owner: args.text("owner"),
        kind: args.text("kind") as OwnerKind,
        pool: args.get("pool") as boolean,
      }),
      [
        {
          code: "install-app",
          text: "Open the address, create the App on GitHub, and install it on each organization, on the repositories that use Codeman. Then sign in.",
        },
      ],
    ),
};

function signIn(verb: Verb): Operation {
  return {
    name: `service.${verb}`,
    class: "write",
    arguments: { service: only("github"), how: only("sign-in") },
    facts: [
      inVault(
        "github",
        verb,
        verb === "connect"
          ? "it will hold your sign-in to the operator App"
          : "your new sign-in takes the place of the earlier one, which is revoked",
      ),
    ],
    returns: STARTED,
    target: { service: "service" },
    run: async (context) =>
      started(await context.services.github.signIn(context), [
        { code: "sign-in", text: "Open the address, and sign in at GitHub." },
        CHECK_ACCOUNT,
      ]),
  };
}

function signInWithCode(verb: Verb): Operation {
  return {
    name: `service.${verb}`,
    class: "write",
    arguments: {
      service: only("github"),
      how: only("code"),
      "client-id": { form: { type: "text", max: 60, pattern: CLIENT_ID } },
    },
    facts: [
      inVault(
        "github",
        verb,
        verb === "connect"
          ? "it will hold your sign-in to the operator App"
          : "your new sign-in takes the place of the earlier one, which is revoked",
      ),
    ],
    returns: STARTED,
    target: { service: "service" },
    run: async (context, args) => {
      // Another computer's App is known only by its client ID.
      const settings = appAddress(context.vault.contents) ?? "its settings";
      return started(
        await context.services.github.signInWithCode(context, args.text("client-id")),
        [
          {
            code: "enter-code",
            text: "Open the address, and enter this code. Enter a code there only when your own computer has just shown it to you.",
          },
          CHECK_ACCOUNT,
          {
            code: "turn-off-device-flow",
            text: `Once you are signed in, an owner of the App opens ${settings} on GitHub, and turns off Enable Device Flow.`,
          },
        ],
      );
    },
  };
}

function prepareGoogle(verb: Verb): Operation {
  return {
    name: `service.${verb}`,
    class: "write",
    arguments: { service: only("google"), how: only("script"), project: { form: PROJECT } },
    facts: [inVault("google", verb, "it will hold a new private key, which never leaves it")],
    returns: { command: COMMAND, source: ADDRESS, advice: ADVICE },
    target: { service: "service", within: "project" },
    run: (context, args) => {
      const { google } = context.services;
      const { setup, replaced, dropped } = google.prepare(context, args.text("project"));
      return {
        ...setup,
        advice: [
          {
            code: "about-google-script",
            text: `The script lets this vault read the project, and touches nothing of Codeman's jobs. It creates the service account ${GOOGLE_NAMES.account}, with four read-only roles, and the identity pool ${GOOGLE_NAMES.pool}, which trusts the vault's public key. It also turns on the APIs that they need.`,
          },
          {
            code: "read-google-script",
            text: "Read the script at its address before you run it: it runs with everything that you may do in the project.",
          },
          {
            code: "run-google-script",
            text: "Open https://shell.cloud.google.com as an owner of the project, and paste the command there. It downloads the script, checks that it is the one at that address, and runs it. If it stops, run it again. Then give the project number that it prints.",
          },
          ...(replaced
            ? [
                {
                  code: "replace-google-key",
                  text: `Leave Cloud Shell open: after the number, the script waits there. Once this says that Google Cloud is connected, go back and answer y, to remove the earlier key, ${replaced.kid}. Until then the vault still uses it, so do not answer before.`,
                },
              ]
            : []),
          ...(dropped
            ? [
                removeGoogleKeys(
                  dropped.project,
                  [dropped.kid],
                  `The vault gave up the unfinished key of the project ${dropped.project}. If you ran its script there: `,
                ),
              ]
            : []),
        ],
      };
    },
  };
}

function finishGoogle(verb: Verb): Operation {
  return {
    name: `service.${verb}`,
    class: "write",
    arguments: {
      service: only("google"),
      how: only("finish"),
      "project-number": { form: PROJECT_NUMBER },
    },
    facts: [
      inVault("google", verb, "the key whose script you ran is put in use"),
      { name: "project", read: (context) => context.services.google.nextProject(context) },
    ],
    returns: { project: PROJECT, advice: ADVICE },
    target: { service: "service" },
    run: async (context, args) => {
      const { google } = context.services;
      const project = google.nextProject(context);
      const earlier = await google.finish(context, args.text("project-number"));
      return { project, advice: earlier ? [endEarlier(earlier, project)] : [] };
    },
  };
}

/** The script of the same project waits to remove the key. Another project's needs a command. */
function endEarlier({ project, kid }: KeyOfProject, next: string): Advice {
  const first =
    project === next
      ? "If the script still waits in Cloud Shell, go back there and answer y: it removes the earlier key, and nothing more is left to do. Otherwise: "
      : "";
  return removeGoogleKeys(project, [kid], first);
}

const KEY_WARNINGS: Readonly<Record<ProviderName, string>> = {
  openrouter:
    "give the key the Read only access level, for the whole organization, since OpenRouter does not say it. With Read/write, whoever steals the key can spend the credits",
  runpod: "give the key the Read Only permission in Runpod's console, since Runpod does not say it",
  salad: `${COPY_SALAD_KEY} A Salad user of the operator's own is better`,
};

function withKey(verb: Verb, service: ProviderName): Operation {
  const inOrganization = service === "salad";
  const organization = (args: Arguments) =>
    inOrganization ? args.text("organization") : undefined;
  return {
    name: `service.${verb}`,
    class: "write",
    arguments: {
      service: only(service),
      ...(inOrganization ? { organization: { form: ORGANIZATION } } : {}),
      key: KEY,
    },
    facts: [
      inVault(
        service,
        verb,
        verb === "connect" ? "it will hold the key" : "the key takes the place of the earlier one",
      ),
      {
        // It also proves, before the person confirms and again after, that the key works.
        name: "account",
        read: async (context, args) => {
          const key = args.text("key");
          refuseForeignKey(service, key);
          return (await checkKey(context, service, key, organization(args))) ?? "not reported";
        },
      },
      says("permission", KEY_PERMISSIONS[service]),
      says("warning", KEY_WARNINGS[service]),
      ...(verb === "replace"
        ? [{ name: "left", read: (context: Context) => leftText(service, context) }]
        : []),
    ],
    returns: { advice: ADVICE },
    target: { service: "service", ...(inOrganization ? { within: "organization" } : {}) },
    run: (context, args) => {
      const advice = verb === "replace" ? leftAt(service, context.vault.contents) : [];
      context.services.change(context, service, {
        credentials: { "": args.text("key") },
        ...(inOrganization ? { settings: { organization: args.text("organization") } } : {}),
      });
      return { advice };
    },
  };
}

function leftText(service: ServiceName, { vault }: Context): string {
  if (service === "google") {
    const keys = googleKeysOf(vault.contents).map((one) => stillAccepted(...one));
    return [...keys, "Once you confirm, Codeman gives the command that removes it."].join(" ");
  }
  return leftAt(service, vault.contents)
    .map(({ text }) => text)
    .join(" ");
}

const DISCONNECT: Operation = {
  name: "service.disconnect",
  class: "write",
  arguments: { service: { form: { type: "choice", of: SERVICES } } },
  facts: [
    {
      name: "vault",
      read: ({ vault, services }, args) => {
        const service = args.text("service") as ServiceName;
        const waiting = service === "github" && services.github.attempt?.state === "waiting";
        if (!waiting && !isKnown(service, vault.contents)) {
          throw new Refusal("failed", `The vault holds nothing of ${TITLES[service]}.`);
        }
        const kept = service === "google" ? ", except the public IDs of its keys" : "";
        return `everything of ${TITLES[service]} is deleted from this computer${kept}`;
      },
    },
    {
      name: "left",
      read: (context, args) => leftText(args.text("service") as ServiceName, context),
    },
  ],
  returns: { advice: ADVICE },
  target: { service: "service" },
  run: async (context, args) => {
    const service = args.text("service") as ServiceName;
    const { contents } = context.vault;
    const { credentials, settings } = contents;
    const advice = leftAt(service, contents);
    if (service === "github") {
      const { asked } = await context.services.github.disconnect(context);
      if (!asked) {
        advice.unshift({
          code: "github-not-asked",
          text: "GitHub did not take the request to end the tokens, so they work until you revoke the App there.",
        });
      }
      return { advice };
    }
    const forget = (values: Readonly<Record<string, string>>) =>
      Object.fromEntries(
        Object.keys(values)
          .filter((name) => belongs(service, name))
          .map((name) => [name.slice(service.length + 1), undefined]),
      );
    const { used, next } = heldKeys(contents);
    const given = [used, next].filter((one) => one !== undefined);
    context.services.change(context, service, {
      credentials: forget(credentials),
      settings: {
        ...forget(settings),
        ...(service === "google" ? discarding(contents, given) : {}),
      },
    });
    return { advice };
  },
};

const STATES = ["missing", "unfinished", "waiting", "connected", "refused", "unreachable"] as const;
type State = (typeof STATES)[number];

/** What a check found. Undefined fields are left out of the answer. */
interface Found {
  readonly state: State;
  readonly problem?: string;
  readonly account?: string;
  readonly organizations?: readonly string[];
}

async function checkService(context: Context, service: ServiceName): Promise<Found> {
  const { credentials, settings } = context.vault.contents;
  if (!isConnected(service, context.vault.contents)) return notConnected(context, service);
  try {
    if (service === "github") {
      return { state: "connected", ...(await context.services.github.check(context)) };
    }
    if (service === "google") {
      const { project } = await context.services.google.check(context);
      return { state: "connected", account: project };
    }
    const key = credentials[service] as string;
    const organization = settings[fullName(service, "organization")];
    const account = await checkKey(context, service, key, organization);
    return { state: "connected", ...(account === undefined ? {} : { account }) };
  } catch (error) {
    if (!(error instanceof ServiceError) || error.kind === "cancelled") throw error;
    return { state: error.kind === "refused" ? "refused" : "unreachable", problem: error.message };
  }
}

function notConnected({ vault, services }: Context, service: ServiceName): Found {
  const { settings } = vault.contents;
  if (service === "github") {
    if (services.github.attempt?.state === "waiting") return { state: "waiting" };
    const { registering, app } = githubNames(settings);
    if (registering) return { state: "unfinished", problem: unfinishedRegistration(registering) };
    if (app) {
      return {
        state: "unfinished",
        problem: `The App ${app} is registered. Install it on each organization, then sign in.`,
      };
    }
  }
  if (service === "google" && settings["google.next-project"]) {
    return {
      state: "unfinished",
      problem: `Run the script in the project ${settings["google.next-project"]}, then give the number that it prints.`,
    };
  }
  return { state: "missing" };
}

const CHECK: Operation = {
  name: "service.check",
  class: "safe-read",
  arguments: { service: { form: { type: "choice", of: SERVICES } } },
  facts: [],
  returns: {
    service: { type: "choice", of: SERVICES },
    state: { type: "choice", of: STATES },
    /** When it was checked, since the same check is answered again for 30 seconds. */
    checked: TIME,
    problem: { ...PROBLEM, optional: true },
    /** GitHub's and Runpod's account, Google Cloud's project, or Salad's organization. */
    account: { ...ACCOUNT, optional: true },
    organizations: { type: "list", of: ACCOUNT, max: 100, optional: true },
    permission: { type: "text", max: 200, optional: true },
    /** For another person, who signs in to the same App with a code. It is public. */
    "client-id": { type: "text", max: 60, pattern: CLIENT_ID, optional: true },
    /** Where the App that this vault registered is installed on one more organization. */
    install: { ...ADDRESS, optional: true },
    /** The sign-in or the registration under way, or the last one that failed. */
    attempt: {
      type: "object",
      fields: {
        state: { type: "choice", of: ["waiting", "failed"] },
        until: TIME,
        problem: { ...PROBLEM, optional: true },
      },
      optional: true,
    },
  },
  target: { service: "service" },
  run: async (context, args) => {
    const service = args.text("service") as ServiceName;
    const found = await checkService(context, service);
    const isGitHub = service === "github";
    const { attempt } = context.services.github;
    const { "github.client-id": client, "github.app": app } = context.vault.contents.settings;
    const permission = Object.hasOwn(KEY_PERMISSIONS, service)
      ? KEY_PERMISSIONS[service as ProviderName]
      : "read only";
    return {
      service,
      checked: context.now().toISOString(),
      ...found,
      ...(found.state === "connected" ? { permission } : {}),
      ...(isGitHub && client ? { "client-id": client } : {}),
      ...(isGitHub && app ? { install: installAddress(app) } : {}),
      ...(isGitHub && attempt ? { attempt } : {}),
    };
  },
};

const VERBS = ["connect", "replace"] as const;

export const SERVICE_OPERATIONS: readonly Operation[] = [
  CHECK,
  REGISTER,
  ...VERBS.flatMap((verb) => [
    signIn(verb),
    signInWithCode(verb),
    prepareGoogle(verb),
    finishGoogle(verb),
    withKey(verb, "openrouter"),
    withKey(verb, "runpod"),
    withKey(verb, "salad"),
  ]),
  DISCONNECT,
];
