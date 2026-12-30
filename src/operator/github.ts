import { createHash, randomBytes } from "node:crypto";
import { isPlainObject } from "./canonical.ts";
import { drawn } from "./credential-formats.ts";
import { ServiceError } from "./errors.ts";
import {
  escapeHtml,
  htmlPage,
  RETURN_PORTS,
  type Reply,
  ReturnListener,
  randomText,
  returnAddress,
} from "./loopback.ts";
import type { Context } from "./operations.ts";
import { Refusal } from "./refusal.ts";
import { failure } from "./service-http.ts";
import type { Services } from "./services.ts";
import { aborted } from "./timers.ts";
import type { VaultContents } from "./vault.ts";

/**
 * GitHub, which the vault reaches as a person signed in to the operator App: a second App of their
 * own, that only reads. See docs/operator/credentials.md#github.
 */

const WEB = "https://github.com";
const API = "https://api.github.com";
const TOKENS = `${WEB}/login/oauth/access_token`;
/** Where a person types the code of the device flow. Never the address that an answer gives. */
export const DEVICE_ADDRESS = `${WEB}/login/device`;
/** The version of the API that docs/web/github/ records. */
const API_VERSION = "2026-03-10";

export const SIGN_IN_MS = 10 * 60_000;
/** An access token is renewed this long before it ends. */
const MARGIN_MS = 5 * 60_000;
const MOST_INSTALLATIONS = 100;

/** A user's or an organization's name, the names of managed users included. */
export const LOGIN = /[A-Za-z0-9](?:[A-Za-z0-9_-]{0,98}[A-Za-z0-9])?/;
export const CLIENT_ID = /[A-Za-z0-9](?:[A-Za-z0-9.]{8,58})[A-Za-z0-9]/;
export const USER_CODE = /[A-Z0-9]{4}-[A-Z0-9]{4}/;
const SLUG = /[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?/;
const CLIENT_SECRET = /[\x21-\x7e]{24,500}/;
const ACCESS_TOKEN = /ghu_[\x21-\x7e]{20,4000}/;
const REFRESH_TOKEN = /ghr_[\x21-\x7e]{20,4000}/;
const DEVICE_CODE = /[\x21-\x7e]{20,500}/;

/** What the operator App may do, by the names that GitHub's API gives to its permissions. */
export const PERMISSIONS = {
  metadata: "read",
  contents: "read",
  actions: "read",
  actions_variables: "read",
  secrets: "read",
  organization_secrets: "read",
  organization_actions_variables: "read",
  organization_administration: "read",
} as const;

export type OwnerKind = "organization" | "user";

export interface Registration {
  /** The organization, or the person, that owns the App. */
  readonly owner: string;
  readonly kind: OwnerKind;
  /** Whether it is for several organizations, which only a public App can be installed on. */
  readonly pool: boolean;
}

/** What the person has to do next: open an address and, in the device flow, type a code there. */
export interface Started {
  readonly address: string;
  readonly until: string;
  readonly code?: string;
}

/** A sign-in or a registration, from the person's confirmation to its end. */
export interface AttemptState {
  readonly state: "waiting" | "failed";
  readonly until: string;
  readonly problem?: string;
}

interface Attempt {
  readonly controller: AbortController;
  /** Once GitHub gave something that is not in the vault yet, it is not cancelled. */
  finishing: boolean;
  shown: AttemptState;
}

interface Pair {
  readonly access: string;
  readonly accessUntil: string;
  readonly refresh: string;
  readonly refreshUntil: string;
}

/** The manifest of an operator App. See docs/web/github/registering-a-github-app-from-a-manifest.md. */
export function manifest(name: string, { owner, pool }: Registration, redirect: string) {
  return {
    name,
    url: `${WEB}/${owner}`,
    description: "Lets Codeman's operator read how Codeman is set up. It writes nothing.",
    public: pool,
    // GitHub asks for an address. While the hook is not active, it sends nothing there.
    hook_attributes: { url: "https://example.com/unused", active: false },
    redirect_url: redirect,
    callback_urls: RETURN_PORTS.map(returnAddress),
    request_oauth_on_install: false,
    default_events: [],
    default_permissions: PERMISSIONS,
  };
}

/** Where an owner finds all their Apps. */
export function appsAddress(owner: string, kind: OwnerKind): string {
  return kind === "user"
    ? `${WEB}/settings/apps`
    : `${WEB}/organizations/${encodeURIComponent(owner)}/settings/apps`;
}

/**
 * The settings of the App that this vault registered, where an owner changes it; undefined when it
 * registered none. No page of GitHub's documentation gives the address.
 */
export function appAddress({ settings }: VaultContents): string | undefined {
  const { "github.owner": owner, "github.app": app } = settings;
  if (!owner || !app) return undefined;
  const [kind, name] = owner.split("/") as [OwnerKind, string];
  return `${appsAddress(name, kind)}/${encodeURIComponent(app)}`;
}

/** What is said of a registration that did not end, since another program may have its code. */
export function unfinishedRegistration(registering: string): string {
  const [kind, owner, name] = registering.split("/") as [OwnerKind, string, string];
  return `The registration of the App ${name} did not end. If GitHub lists it in ${appsAddress(owner, kind)}, delete it there, since another program may have received its code. Then register again.`;
}

export class GitHub {
  readonly #services: Services;
  #attempt: Attempt | undefined;
  #renewal: Promise<string> | undefined;
  /** A pair that GitHub gave and that could not be written, with the refresh token it replaces. */
  #unsaved: { readonly pair: Pair; readonly after: string } | undefined;

  constructor(services: Services) {
    this.#services = services;
  }

  get attempt(): AttemptState | undefined {
    return this.#attempt?.shown;
  }

  /**
   * An access token that still works, renewed when it is about to end. The new pair is in the
   * vault's file before its access token is used: GitHub ends the earlier pair at once, so a
   * crash in between would lose the sign-in. Calls at the same time share one renewal.
   */
  async token(context: Context): Promise<string> {
    const pair = pairIn(context.vault.contents);
    if (!pair) throw new Refusal("failed", "Nobody is signed in to GitHub.");
    const now = this.#services.clock.wall();
    if (!this.#unsaved && Date.parse(pair.accessUntil) - MARGIN_MS > now) return pair.access;
    this.#renewal ??= context
      .finish(() => this.#renew(context, pair))
      .finally(() => {
        this.#renewal = undefined;
      });
    return this.#renewal;
  }

  /** Who is signed in, and the first 100 accounts where both the person and the App are. */
  async check(context: Context): Promise<{ account: string; organizations: string[] }> {
    const token = await this.token(context);
    const account = await this.#account(context, token);
    const answer = await this.#read(
      context,
      token,
      `/user/installations?per_page=${MOST_INSTALLATIONS}`,
    );
    if (!isPlainObject(answer) || !Array.isArray(answer.installations)) throw unreadable();
    const organizations = answer.installations.map((one) => textIn(one?.account, "login", LOGIN));
    return { account, organizations: [...new Set(organizations)].slice(0, MOST_INSTALLATIONS) };
  }

  /** Registers the operator App: gives the page that sends the person's browser to GitHub. */
  async register(context: Context, registration: Registration): Promise<Started> {
    const attempt = this.#begin();
    const name = `codeman-operator-${randomBytes(3).toString("hex")}`;
    const { owner, kind } = registration;
    const registering = `${kind}/${owner}/${name}`;
    const state = randomText();
    const listener = await this.#listen(attempt, state);
    try {
      // In the file, so that the person hears of an App left behind even after a crash.
      this.#services.change(context, "github", { settings: { registering } });
    } catch (error) {
      listener.close();
      throw error;
    }
    const action = `${appsAddress(owner, kind)}/new?state=${state}`;
    const value = JSON.stringify(manifest(name, registration, listener.address));
    const address = listener.serve(
      htmlPage(
        "Register the operator's App",
        `<p>GitHub shows you the App <b>${escapeHtml(name)}</b> before it creates it. It only reads.</p><form method="post" action="${escapeHtml(action)}"><input type="hidden" name="manifest" value="${escapeHtml(value)}"><button>Continue on GitHub</button></form>`,
      ),
    );
    const goOn = async (background: Context, signal: AbortSignal) => {
      try {
        const { code, reply } = await this.#returned(listener, signal);
        // The browser leaves the address with the code whatever happens.
        let next: Reply = { to: appsAddress(owner, kind) };
        try {
          if (code === undefined) throw new Refusal("failed", "GitHub sent no code.");
          attempt.finishing = true;
          const app = await background.finish(() =>
            this.#convert(background, code, registration, registering),
          );
          next = { to: installAddress(app) };
        } finally {
          reply(next);
        }
      } finally {
        listener.close();
      }
    };
    this.#run(context, attempt, goOn, unfinishedRegistration(registering));
    return { address, until: attempt.shown.until };
  }

  /** Signs in through the browser, to the App that this vault registered. */
  async signIn(context: Context): Promise<Started> {
    const { credentials, settings } = context.vault.contents;
    const secret = credentials["github.client-secret"];
    const client = settings["github.client-id"];
    if (!secret || !client) {
      throw new Refusal(
        "failed",
        "This vault has no operator App of its own to sign in to. Register one, or sign in with a code.",
      );
    }
    const attempt = this.#begin();
    const state = randomText();
    const verifier = drawn(randomText, challengeOf);
    this.#services.keep("github", "verifier", verifier);
    const listener = await this.#listen(attempt, state);
    this.#run(context, attempt, async (background, signal) => {
      try {
        const { code, reply } = await this.#returned(listener, signal);
        let page = "It did not work. Go back to Codeman to see why.";
        try {
          if (code === undefined) {
            throw new Refusal("failed", "GitHub sent no code. The sign-in was cancelled there.");
          }
          await this.#replace(background, attempt, () =>
            this.#trade({
              client_id: client,
              client_secret: secret,
              code,
              redirect_uri: listener.address,
              code_verifier: verifier,
            }),
          );
          page = "You are signed in. Go back to Codeman, and check that the account is yours.";
        } finally {
          reply({ page: htmlPage("Codeman's operator", `<p>${page}</p>`) });
        }
      } finally {
        listener.close();
      }
      await this.#remember(background);
    });
    const query = new URLSearchParams({
      client_id: client,
      redirect_uri: listener.address,
      state,
      code_challenge: challengeOf(verifier),
      code_challenge_method: "S256",
      // The browser may be signed in with another account than the one the person means.
      prompt: "select_account",
    });
    return { address: `${WEB}/login/oauth/authorize?${query}`, until: attempt.shown.until };
  }

  /** Signs in with a code, to the App that another person of the pool registered. */
  async signInWithCode(context: Context, client: string): Promise<Started> {
    const own = context.vault.contents.settings["github.client-id"];
    if (own !== undefined && own !== client) {
      throw new Refusal("failed", "This vault uses another App. Disconnect GitHub first.");
    }
    const attempt = this.#begin();
    const { code, device, interval, lasts } = await this.#orForget(
      attempt,
      this.#deviceCode(client, appAddress(context.vault.contents)),
    );
    let seconds = Math.max(5, interval);
    this.#run(context, attempt, async (background, signal) => {
      const { timers, clock } = this.#services;
      const last = clock.monotonic() + Math.min(SIGN_IN_MS, lasts * 1000);
      for (;;) {
        await timers.pause(seconds * 1000, signal);
        if (signal.aborted) throw cancelled();
        if (clock.monotonic() >= last) throw late();
        // Any of the answers may bring the tokens, so a lock waits for each.
        const more = await background.finish(async () => {
          attempt.finishing = true;
          const given = await this.#poll(client, device);
          if (given.error === "authorization_pending" || given.error === "slow_down") {
            attempt.finishing = false;
            const asked = typeof given.interval === "number" ? given.interval : 0;
            return given.error === "slow_down" ? Math.max(seconds + 5, asked) : seconds;
          }
          await this.#replace(background, attempt, async () => this.#pair(given), client);
          return undefined;
        });
        if (more === undefined) break;
        seconds = Math.min(60, more);
      }
      await this.#remember(background);
    });
    return { address: DEVICE_ADDRESS, code, until: attempt.shown.until };
  }

  async #deviceCode(client: string, settings: string | undefined) {
    const answer = await this.#form(`${WEB}/login/device/code`, { client_id: client });
    if (isPlainObject(answer) && answer.error !== undefined) {
      throw refusedTrade(answer.error, settings);
    }
    const device = textIn(answer, "device_code", DEVICE_CODE);
    this.#services.keep("github", "device-code", device);
    return {
      code: textIn(answer, "user_code", USER_CODE),
      device,
      interval: secondsIn(answer, "interval"),
      lasts: secondsIn(answer, "expires_in"),
    };
  }

  /**
   * Ends a sign-in under way, revokes the tokens and forgets everything of GitHub. It says
   * whether GitHub took the revocation, which it never confirms.
   */
  async disconnect(context: Context): Promise<{ asked: boolean }> {
    this.#supersede();
    return context.finish(async () => {
      const asked = await this.#revoke(context);
      const { contents } = context.vault;
      const forget = (values: Readonly<Record<string, string>>) =>
        Object.fromEntries(
          Object.keys(values)
            .filter((name) => name.startsWith("github."))
            .map((name) => [name.slice("github.".length), undefined]),
        );
      this.#services.change(context, "github", {
        credentials: forget(contents.credentials),
        settings: forget(contents.settings),
      });
      return { asked };
    });
  }

  /** Takes the place of the attempt before, unless GitHub already gave it something. */
  #supersede(): void {
    if (this.#attempt?.finishing && this.#attempt.shown.state === "waiting") {
      throw new Refusal("busy", "GitHub is answering the sign-in before. Try again in a moment.");
    }
    this.#attempt?.controller.abort();
    this.#attempt = undefined;
    this.#services.version += 1;
  }

  /** At once, before anything that waits, so that of two at the same time only one goes on. */
  #begin(): Attempt {
    this.#supersede();
    const until = new Date(this.#services.clock.wall() + SIGN_IN_MS).toISOString();
    const attempt: Attempt = {
      controller: new AbortController(),
      finishing: false,
      shown: { state: "waiting", until },
    };
    this.#attempt = attempt;
    return attempt;
  }

  /** What an attempt waits for before it can go on. Without it, there is no attempt. */
  async #orForget<T>(attempt: Attempt, work: Promise<T>): Promise<T> {
    try {
      return await work;
    } catch (error) {
      if (this.#attempt === attempt) this.#attempt = undefined;
      throw error;
    }
  }

  /** The listener comes before the address, and before anything is said to be under way. */
  #listen(attempt: Attempt, state: string): Promise<ReturnListener> {
    const { clock, ports } = this.#services;
    const last = clock.monotonic() + SIGN_IN_MS;
    const isOpen = () => !attempt.controller.signal.aborted && clock.monotonic() < last;
    return this.#orForget(attempt, ReturnListener.open(ports, state, isOpen));
  }

  /** The browser's return, or an error when 10 minutes pass or the attempt is cancelled. */
  async #returned(listener: ReturnListener, signal: AbortSignal) {
    const returned = await Promise.race([listener.returned, aborted(signal)]);
    if (!returned) throw cancelled();
    return returned;
  }

  /** Goes on with an attempt after its operation answered, and keeps how it ended. */
  #run(
    context: Context,
    attempt: Attempt,
    work: (context: Context, signal: AbortSignal) => Promise<void>,
    /** What the person does when it fails. */
    advice?: string,
  ): void {
    context.background(async (background) => {
      const limit = this.#services.timers.limit(
        SIGN_IN_MS,
        AbortSignal.any([background.signal, attempt.controller.signal]),
      );
      try {
        await work(background, limit.signal);
        if (this.#attempt === attempt) this.#attempt = undefined;
      } catch (error) {
        const cause = limit.passed ? late() : error;
        const problem = [messageOf(cause), ...(advice ? [advice] : [])].join(" ");
        attempt.shown = { ...attempt.shown, state: "failed", problem };
        throw cause;
      } finally {
        limit.end();
        this.#services.version += 1;
      }
    });
  }

  /** Trades the manifest's code. The private key and the webhook's secret end here, unread. */
  async #convert(
    context: Context,
    code: string,
    { owner }: Registration,
    registering: string,
  ): Promise<string> {
    const answer = await this.#services.http.json(
      "github",
      `${API}/app-manifests/${encodeURIComponent(code)}/conversions`,
      { method: "POST", headers: apiHeaders() },
    );
    if (!isPlainObject(answer)) throw unreadable();
    delete answer.pem;
    delete answer.webhook_secret;
    const secret = textIn(answer, "client_secret", CLIENT_SECRET);
    this.#services.keep("github", "client-secret", secret);
    const client = textIn(answer, "client_id", CLIENT_ID);
    const slug = textIn(answer, "slug", SLUG);
    const { permissions } = answer;
    // Another program could have made the browser come back with the code of an App of its own.
    if (textIn(answer.owner, "login", LOGIN).toLowerCase() !== owner.toLowerCase()) {
      throw new Refusal("failed", `The App that GitHub registered is not of ${owner}.`);
    }
    if (!isPlainObject(permissions) || Object.values(permissions).some((one) => one !== "read")) {
      throw new Refusal("failed", "The App that GitHub registered may do more than read.");
    }
    this.#services.change(context, "github", {
      credentials: { "client-secret": secret },
      settings: {
        "client-id": client,
        app: slug,
        owner: registering.split("/").slice(0, 2).join("/"),
        registering: undefined,
      },
    });
    return slug;
  }

  /**
   * Puts a new sign-in in the vault. The one before, if any, is revoked first: the person already
   * came back from GitHub, and no page of GitHub says that revoking an old token of a person
   * leaves the new ones of the same App alone.
   */
  async #replace(
    context: Context,
    attempt: Attempt,
    trade: () => Promise<Pair>,
    client?: string,
  ): Promise<void> {
    attempt.finishing = true;
    await context.finish(async () => {
      await this.#revoke(context);
      const pair = await trade();
      this.#services.change(context, "github", {
        ...valuesOf(pair),
        settings: {
          ...valuesOf(pair).settings,
          via: client === undefined ? "browser" : "code",
          account: undefined,
          ...(client === undefined ? {} : { "client-id": client }),
        },
      });
      this.#unsaved = undefined;
    });
  }

  /** Learns whose sign-in it is, for the texts that name it. Without it, the sign-in still works. */
  async #remember(context: Context): Promise<void> {
    try {
      const account = await this.#account(context, await this.token(context));
      this.#services.change(context, "github", { settings: { account } });
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
    }
  }

  async #renew(context: Context, pair: Pair): Promise<string> {
    if (!this.#unsaved) {
      const { credentials, settings } = context.vault.contents;
      if (Date.parse(pair.refreshUntil) <= this.#services.clock.wall()) throw ended();
      const secret = credentials["github.client-secret"];
      const next = await this.#trade({
        client_id: settings["github.client-id"] as string,
        // Not for a sign-in made with a code, for which GitHub asks for none.
        ...(settings["github.via"] === "browser" && secret ? { client_secret: secret } : {}),
        grant_type: "refresh_token",
        refresh_token: pair.refresh,
      });
      this.#unsaved = { pair: next, after: pair.refresh };
    }
    const { pair: next, after } = this.#unsaved;
    // A sign-in replaced meanwhile must not come back.
    if (context.vault.contents.credentials["github.refresh-token"] !== after) {
      this.#unsaved = undefined;
      throw new Refusal("changed", "The sign-in to GitHub changed meanwhile. Try again.");
    }
    // When it cannot be written, it stays here for the next call, and is not used.
    this.#services.change(context, "github", valuesOf(next));
    this.#unsaved = undefined;
    return next.access;
  }

  /** Asks GitHub to end every token that this vault has, and says whether it took the request. */
  async #revoke(context: Context): Promise<boolean> {
    // One under way would bring a new pair.
    await this.#renewal?.catch(() => {});
    const pairs = [pairIn(context.vault.contents), this.#unsaved?.pair];
    const credentials = pairs.flatMap((pair) => (pair ? [pair.access, pair.refresh] : []));
    this.#unsaved = undefined;
    if (credentials.length === 0) return true;
    try {
      await this.#services.http.bytes("github", `${API}/credentials/revoke`, {
        method: "POST",
        // GitHub refuses it with an `Authorization`.
        headers: { ...apiHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ credentials }),
      });
      return true;
    } catch (error) {
      if (error instanceof ServiceError || error instanceof Refusal) return false;
      throw error;
    }
  }

  async #trade(form: Record<string, string>): Promise<Pair> {
    return this.#pair(await this.#ask(form));
  }

  /** Asks for tokens. GitHub answers 200 with an `error` too. */
  async #ask(form: Record<string, string>): Promise<Record<string, unknown>> {
    const answer = await this.#form(TOKENS, form);
    if (!isPlainObject(answer)) throw unreadable();
    return answer;
  }

  /** Asks whether the code was typed. A call that did not reach GitHub is tried again. */
  async #poll(client: string, device: string): Promise<Record<string, unknown>> {
    try {
      return await this.#ask({
        client_id: client,
        device_code: device,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      });
    } catch (error) {
      const again =
        error instanceof ServiceError && (error.kind === "unreachable" || error.kind === "slow");
      if (again) return { error: "slow_down" };
      throw error;
    }
  }

  #pair(answer: Record<string, unknown>): Pair {
    if (answer.error !== undefined) throw refusedTrade(answer.error);
    const access = textIn(answer, "access_token", ACCESS_TOKEN);
    this.#services.keep("github", "access-token", access);
    if (answer.refresh_token === undefined) {
      throw new Refusal(
        "failed",
        "The App gives sign-ins that never end, which the operator does not keep. Turn on the expiration of its user access tokens on GitHub, and revoke this sign-in there.",
      );
    }
    const refresh = textIn(answer, "refresh_token", REFRESH_TOKEN);
    this.#services.keep("github", "refresh-token", refresh);
    const after = (name: string) =>
      new Date(this.#services.clock.wall() + secondsIn(answer, name) * 1000).toISOString();
    return {
      access,
      accessUntil: after("expires_in"),
      refresh,
      refreshUntil: after("refresh_token_expires_in"),
    };
  }

  /** A form to GitHub. It is never cut by a lock: what GitHub gives in return must be saved. */
  #form(url: string, form: Record<string, string>): Promise<unknown> {
    return this.#services.http.json("github", url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
  }

  async #account(context: Context, token: string): Promise<string> {
    return textIn(await this.#read(context, token, "/user"), "login", LOGIN);
  }

  /**
   * The JSON at a path of the API, for `doctor/`. Its callers write the path: no argument of an
   * operation gives one.
   */
  async read(context: Context, path: string): Promise<unknown> {
    return this.#read(context, await this.token(context), path);
  }

  /** A file of a repository as it is; undefined when there is none. */
  async file(context: Context, path: string): Promise<string | undefined> {
    const token = await this.token(context);
    const headers = {
      ...apiHeaders(),
      Accept: "application/vnd.github.raw+json",
      Authorization: `Bearer ${token}`,
    };
    const { http } = this.#services;
    try {
      const bytes = await http.bytes("github", `${API}${path}`, {
        headers,
        signal: context.signal,
      });
      return bytes.toString("utf8");
    } catch (error) {
      if (error instanceof ServiceError && error.status === 404) return undefined;
      throw error;
    }
  }

  #read({ signal }: Context, token: string, path: string): Promise<unknown> {
    return this.#services.http.json("github", `${API}${path}`, {
      headers: { ...apiHeaders(), Authorization: `Bearer ${token}` },
      signal,
    });
  }
}

function apiHeaders(): Record<string, string> {
  return { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": API_VERSION };
}

/** The sign-in in the vault; undefined when there is none. */
export function pairIn({ credentials, settings }: VaultContents): Pair | undefined {
  const access = credentials["github.access-token"];
  const refresh = credentials["github.refresh-token"];
  const accessUntil = settings["github.access-until"];
  const refreshUntil = settings["github.refresh-until"];
  return access && refresh && accessUntil && refreshUntil
    ? { access, accessUntil, refresh, refreshUntil }
    : undefined;
}

function valuesOf({ access, accessUntil, refresh, refreshUntil }: Pair) {
  return {
    credentials: { "access-token": access, "refresh-token": refresh },
    settings: { "access-until": accessUntil, "refresh-until": refreshUntil },
  };
}

/** A text of an answer, only when the whole of it has its form. */
export function textIn(value: unknown, name: string, form: RegExp): string {
  const text = isPlainObject(value) ? value[name] : undefined;
  if (typeof text !== "string" || !new RegExp(`^(?:${form.source})$`).test(text)) {
    throw unreadable();
  }
  return text;
}

/** A number of seconds of an answer, up to a year. */
function secondsIn(value: unknown, name: string): number {
  const seconds = isPlainObject(value) ? value[name] : undefined;
  if (typeof seconds !== "number" || !(seconds >= 0 && seconds <= 366 * 86_400)) throw unreadable();
  return Math.floor(seconds);
}

/** `settings` is the address of the App's, when it is known. */
function refusedTrade(error: unknown, settings = "its settings on GitHub"): Error {
  // Only these are known by name; any other text of GitHub's stays here.
  const known: Readonly<Record<string, string>> = {
    access_denied: "The sign-in was cancelled on GitHub.",
    expired_token: "The code was not typed in time. Sign in again.",
    device_flow_disabled: `The App does not take codes. One of its owners turns on Enable Device Flow in ${settings} and turns it off once you are signed in.`,
    bad_refresh_token: ENDED,
    incorrect_client_credentials:
      "GitHub does not accept the App's client ID or client secret. The App may have been deleted, or its secret changed.",
  };
  const message = typeof error === "string" && Object.hasOwn(known, error) ? known[error] : "";
  return new ServiceError("refused", message || "GitHub refused the sign-in. Sign in again.");
}

const ENDED = "The sign-in to GitHub ended. Sign in again.";
const ended = () => new ServiceError("refused", ENDED);
const unreadable = () => failure("github", "unreadable");
const cancelled = () => new Refusal("changed", "Another attempt, or a lock, took its place.");
const late = () => new Refusal("expired", "Nobody came back from GitHub in 10 minutes.");

/** What GitHub is shown of a PKCE verifier, before it is given the verifier itself. */
function challengeOf(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** Where a person installs an App, one organization at a time, also after its registration. */
export function installAddress(app: string): string {
  return `${WEB}/apps/${app}/installations/new`;
}

/** The message of an error written for a person. Any other may quote anything. */
function messageOf(error: unknown): string {
  return error instanceof Refusal || error instanceof ServiceError
    ? error.message
    : "The broker failed.";
}
