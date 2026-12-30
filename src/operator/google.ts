import { createECDH, createHash, createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { DATASTORE, type GoogleIdentity, serviceAccountTokens } from "../store/google.ts";
import { encodeBase64url } from "./base64url.ts";
import { drawn } from "./credential-formats.ts";
import { ServiceError } from "./errors.ts";
import { KEY_ID, type Setup, setupOf } from "./google-setup.ts";
import type { Context } from "./operations.ts";
import { Refusal } from "./refusal.ts";
import { failure } from "./service-http.ts";
import type { Services } from "./services.ts";
import type { VaultContents } from "./vault.ts";

/**
 * Google Cloud, which the vault reaches as an identity provider of its own: it signs a token that
 * Google trades for one of a read-only service account. See
 * docs/operator/credentials.md#google-cloud.
 */

/**
 * The names that the setup script gives, in the project of the backend. They are fixed, so no
 * argument can lead the operator to the pool of Codeman's jobs.
 */
export const GOOGLE_NAMES = {
  pool: "codeman-operator",
  provider: "vault",
  account: "codeman-operator",
  subject: "codeman-operator",
  /** Nobody can register it, so nobody can publish keys there. */
  issuer: "https://operator.codeman.invalid",
} as const;

/** The whole life of a token that the vault signs. */
const TOKEN_SECONDS = 5 * 60;
/**
 * What `doctor` may do with its token, the narrowest that docs/web/ lists for each read: the
 * database, the rules, the project's policy, and the pool. The last has no read-only form, so the
 * service account's roles are what keeps it to reading.
 */
export const DOCTOR_SCOPES = [
  DATASTORE,
  "https://www.googleapis.com/auth/firebase.readonly",
  "https://www.googleapis.com/auth/cloudplatformprojects.readonly",
  "https://www.googleapis.com/auth/iam",
] as const;
/** Google's clock may be behind this one. */
const EARLY_SECONDS = 30;
/** How long new access may take to apply, and the pause between tries. */
export const PATIENCE_MS = 8 * 60_000;
export const RETRY_MS = 15_000;
const DENIED = "PERMISSION_DENIED";
/** What its token service says of a key, a subject or a provider that it does not accept. */
const UNKNOWN = ["invalid_grant", "unauthorized_client", "invalid_target"];

export interface PublicJwk {
  readonly kty: "EC";
  readonly alg: "ES256";
  readonly use: "sig";
  readonly kid: string;
  readonly crv: "P-256";
  readonly x: string;
  readonly y: string;
}

/** A new private key: the number alone, in base64url, from which the public half is computed. */
export function newPrivateKey(draw: () => string = drawPrivateKey): string {
  // The vault keeps it, so a command that came out changed would do so each time.
  return drawn(draw, publicPoint);
}

function drawPrivateKey(): string {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return privateKey.export({ format: "jwk" }).d as string;
}

/** The public half, with exactly the fields that Google's reference lists for an uploaded key. */
export function publicJwk(privateKey: string): PublicJwk {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(privateKey, "base64url");
  const point = ecdh.getPublicKey();
  const kid = createHash("sha256").update(point).digest("hex").slice(0, 32);
  const [x, y] = [point.subarray(1, 33), point.subarray(33)].map(encodeBase64url) as [
    string,
    string,
  ];
  return { kty: "EC", alg: "ES256", use: "sig", kid, crv: "P-256", x, y };
}

/** The two numbers of the public half, as the setup script takes them: it makes the same JWK. */
export function publicPoint(privateKey: string): string {
  const { x, y } = publicJwk(privateKey);
  return `${x}.${y}`;
}

/** A token for one audience, signed by the vault's key. */
export function signedToken(privateKey: string, audience: string, now: number): string {
  const { kty, crv, x, y, kid, alg } = publicJwk(privateKey);
  const issued = Math.floor(now / 1000) - EARLY_SECONDS;
  const text = [
    { alg, kid, typ: "JWT" },
    {
      iss: GOOGLE_NAMES.issuer,
      sub: GOOGLE_NAMES.subject,
      aud: audience,
      iat: issued,
      exp: issued + TOKEN_SECONDS,
    },
  ]
    .map((part) => encodeBase64url(Buffer.from(JSON.stringify(part))))
    .join(".");
  const key = createPrivateKey({ format: "jwk", key: { kty, crv, x, y, d: privateKey } });
  const signature = sign("sha256", Buffer.from(text), { key, dsaEncoding: "ieee-p1363" });
  return `${text}.${encodeBase64url(signature)}`;
}

/** One key of the vault, in the project whose provider has it. */
export interface KeyOfProject {
  readonly project: string;
  readonly kid: string;
}

/**
 * The setting with the keys that the vault gave up, which Google accepts until an owner removes
 * them. It has only public IDs, as `<project>/<key ID>` with spaces between them. It stays when
 * Google Cloud is disconnected, and does not count as holding anything of it.
 */
export const DISCARDED = "google.discarded-keys";

export function discardedKeys({ settings }: VaultContents): KeyOfProject[] {
  return (settings[DISCARDED] ?? "").split(" ").flatMap((one) => {
    const [project = "", kid = ""] = one.split("/");
    return project !== "" && KEY_ID.test(kid) ? [{ project, kid }] : [];
  });
}

/** The keys that the vault holds: the one in use, and the next one, whose script may have run. */
export function heldKeys({ credentials, settings }: VaultContents): {
  readonly used: KeyOfProject | undefined;
  readonly next: KeyOfProject | undefined;
} {
  const of = (key: string | undefined, project: string | undefined) =>
    key && project ? { project, kid: publicJwk(key).kid } : undefined;
  return {
    used: of(credentials["google.key"], settings["google.project"]),
    next: of(credentials["google.next-key"], settings["google.next-project"]),
  };
}

/**
 * The setting above once the vault gives these keys up, by its name after the service's. What it
 * has stays as it is, even in a form that a later version may write.
 */
export function discarding({ settings }: VaultContents, given: readonly KeyOfProject[]) {
  const earlier = settings[DISCARDED];
  const all = [
    ...(earlier ? earlier.split(" ") : []),
    ...given.map(({ project, kid }) => `${project}/${kid}`),
  ];
  return all.length === 0 ? {} : { "discarded-keys": [...new Set(all)].join(" ") };
}

export function operatorIdentity(project: string, projectNumber: string): GoogleIdentity {
  const { pool, provider, account } = GOOGLE_NAMES;
  return {
    provider: `projects/${projectNumber}/locations/global/workloadIdentityPools/${pool}/providers/${provider}`,
    serviceAccount: `${account}@${project}.iam.gserviceaccount.com`,
  };
}

/** In the vault: the key in use, and the next one, whose script the person has yet to run. */
export class GoogleCloud {
  readonly #services: Services;

  constructor(services: Services) {
    this.#services = services;
  }

  /**
   * The setup for a new key. Asked again for the same project, it is the same command. `replaced`
   * is the key in use when it is in that project, which the script offers to remove at its end.
   * `dropped` is the unfinished key of another project, which this one takes the place of.
   */
  prepare(
    context: Context,
    project: string,
  ): { setup: Setup; replaced?: KeyOfProject; dropped?: KeyOfProject } {
    const { contents } = context.vault;
    const { used, next } = heldKeys(contents);
    const isAgain = next?.project === project;
    const key = isAgain ? (contents.credentials["google.next-key"] as string) : newPrivateKey();
    if (!isAgain) {
      this.#services.change(context, "google", {
        credentials: { "next-key": key },
        settings: { "next-project": project, ...discarding(contents, next ? [next] : []) },
      });
    }
    const replaced = used?.project === project ? used : undefined;
    return {
      setup: setupOf(project, publicPoint(key), replaced ? [replaced.kid] : []),
      ...(replaced ? { replaced } : {}),
      ...(next && !isAgain ? { dropped: next } : {}),
    };
  }

  /** The project whose script the person ran. */
  nextProject(context: Context): string {
    const project = context.vault.contents.settings["google.next-project"];
    if (project === undefined) {
      throw new Refusal("failed", "Ask for the script of Google Cloud first, and run it there.");
    }
    return project;
  }

  /**
   * Tries the next key until Google accepts it, then puts it in use. Gives the key that it
   * replaced, which Google still accepts.
   */
  async finish(context: Context, projectNumber: string): Promise<KeyOfProject | undefined> {
    const project = this.nextProject(context);
    const key = context.vault.contents.credentials["google.next-key"] as string;
    await this.#patiently(context, () => this.#token(context, project, projectNumber, key));
    const earlier = heldKeys(context.vault.contents).used;
    this.#services.change(context, "google", {
      credentials: { key, "next-key": undefined },
      settings: {
        project,
        "project-number": projectNumber,
        "next-project": undefined,
        ...discarding(context.vault.contents, earlier ? [earlier] : []),
      },
    });
    return earlier;
  }

  /** Makes a new exchange, which proves that Google still accepts the key. */
  async check(context: Context): Promise<{ project: string }> {
    const { credentials, settings } = context.vault.contents;
    const project = settings["google.project"] as string;
    const number = settings["google.project-number"] as string;
    await this.#token(context, project, number, credentials["google.key"] as string);
    return { project };
  }

  /** The project that the vault reaches; undefined when Google Cloud is not connected. */
  connected({ vault }: Context): { project: string; number: string } | undefined {
    const { credentials, settings } = vault.contents;
    const project = settings["google.project"];
    const number = settings["google.project-number"];
    return credentials["google.key"] && project && number ? { project, number } : undefined;
  }

  /**
   * What reads addresses of Google Cloud for `doctor/`, with one token for them all. The callers
   * write the addresses. A `POST` is for the one read that has no other form.
   */
  async reader(context: Context): Promise<(url: string, body?: unknown) => Promise<unknown>> {
    const { project, number } = this.connected(context) ?? { project: "", number: "" };
    const key = context.vault.contents.credentials["google.key"] as string;
    const token = await this.#token(context, project, number, key, DOCTOR_SCOPES);
    const { http } = this.#services;
    const { signal } = context;
    return (url, body) => {
      const headers = { Authorization: `Bearer ${token}` };
      if (body === undefined) return http.json("google", url, { headers, signal });
      return http.json("google", url, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
    };
  }

  /** The same exchange as the jobs' own, with a token that the vault signs in GitHub's place. */
  async #token(
    context: Context,
    project: string,
    number: string,
    key: string,
    scopes?: readonly string[],
  ): Promise<string> {
    const { http, clock } = this.#services;
    const keep = (token: string) => this.#services.keep("google", "token", token);
    const tokens = serviceAccountTokens(operatorIdentity(project, number), {
      idToken: async (audience) => {
        const token = signedToken(key, audience, clock.wall());
        keep(token);
        return token;
      },
      mask: keep,
      ...(scopes ? { scopes } : {}),
      fetch: http.fetchFor("google", { signal: context.signal, reasons: [DENIED, ...UNKNOWN] }),
      now: () => clock.wall(),
    });
    try {
      return await tokens();
    } catch (error) {
      if (error instanceof ServiceError && UNKNOWN.includes(error.reason ?? "")) {
        throw new ServiceError(
          "refused",
          `Google Cloud does not accept the vault's key. Check that the script ran to its end in the project ${project}, that ${number} is its number, and that nobody removed the key.`,
        );
      }
      if (error instanceof ServiceError || error instanceof Refusal) throw error;
      // An answer without a token. Its error is not this code's own, so it stays here.
      throw failure("google", "unreadable");
    }
  }

  /** Google may refuse a new account for some minutes. Only that refusal is tried again. */
  async #patiently(context: Context, attempt: () => Promise<unknown>): Promise<void> {
    const { timers } = this.#services;
    const limit = timers.limit(PATIENCE_MS, context.signal);
    try {
      for (;;) {
        try {
          await attempt();
          return;
        } catch (error) {
          const refused = error instanceof ServiceError && error.reason === DENIED;
          if (!refused || context.signal.aborted) throw error;
          if (limit.passed) {
            throw new ServiceError(
              "refused",
              "Google Cloud still refuses the vault's key after 8 minutes. Check that the script ended without an error, in the right project, and that this is the project's number. Then try again.",
            );
          }
        }
        await timers.pause(RETRY_MS, limit.signal);
      }
    } finally {
      limit.end();
    }
  }
}
