import { createHash, randomBytes } from "node:crypto";
import type { FakeServices, ServiceReply, ServiceRequest } from "./services.ts";

/** GitHub's side of the operator App: its registration, its sign-ins and their tokens. */

export const PEM = `-----BEGIN RSA PRIVATE KEY-----\nplanted${"A".repeat(50)}\n-----END RSA PRIVATE KEY-----`;
export const WEBHOOK_SECRET = "planted-webhook-secret-of-the-app";

const random = () => randomBytes(20).toString("hex");

export class GitHubService {
  readonly services: FakeServices;
  readonly client = { id: "Iv23liPLANTEDclient1", secret: `planted${random()}` };
  readonly slug = "codeman-operator-abc123";
  owner = "acme";
  login = "octocat";
  organizations = ["acme"];
  /** Those of them that are a person's account. */
  users: string[] = [];
  permissions: Record<string, string> = { metadata: "read", contents: "read" };
  /** The pair that works now. Any other was replaced or revoked. */
  pair: { access: string; refresh: string } | undefined;
  /** Every credential it ever gave. */
  readonly given: string[] = [];
  readonly revoked: string[] = [];
  readonly #codes = new Map<string, { challenge: string; redirect: string }>();
  readonly #manifests = new Set<string>();
  /** The errors that the device flow answers before the tokens. */
  waiting: Record<string, unknown>[] = [];
  /** Changes an answer with tokens, or fails before giving them. */
  onTokens: (tokens: Record<string, unknown>) => ServiceReply | "cut" | "hang" = (body) => ({
    body,
  });

  constructor(services: FakeServices) {
    this.services = services;
    services.on("POST github.com/login/oauth/access_token", (call) => this.#tokens(call));
    services.on("POST github.com/login/device/code", (call) => {
      this.#knows(new URLSearchParams(call.body));
      return {
        body: {
          device_code: this.#give(random()),
          user_code: "WDJB-MJHT",
          // Not where a person is sent.
          verification_uri: "https://example.com/planted",
          expires_in: 900,
          interval: 5,
        },
      };
    });
    services.on("POST api.github.com/app-manifests/", ({ to }) => {
      const code = to.split("/")[2] as string;
      if (!this.#manifests.delete(code)) return { status: 404, body: { message: "Not Found" } };
      return {
        status: 201,
        body: {
          id: 1,
          slug: this.slug,
          client_id: this.client.id,
          client_secret: this.client.secret,
          pem: PEM,
          webhook_secret: WEBHOOK_SECRET,
          owner: { login: this.owner },
          permissions: this.permissions,
        },
      };
    });
    services.on("POST api.github.com/credentials/revoke", ({ headers, body }) => {
      if (headers.authorization) return { status: 403 };
      const { credentials } = JSON.parse(body) as { credentials: string[] };
      this.revoked.push(...credentials);
      const { pair } = this;
      if (pair && credentials.includes(pair.access)) this.pair = undefined;
      return { status: 202, body: {} };
    });
    const signedIn = (read: () => unknown) => (call: ServiceRequest) =>
      this.refusal(call) ?? { body: read() };
    services.on(
      "GET api.github.com/user",
      signedIn(() => ({ login: this.login, email: "planted@example.com" })),
    );
    services.on(
      "GET api.github.com/user/installations",
      signedIn(() => ({
        total_count: this.organizations.length,
        installations: this.organizations.map((login, at) => ({
          id: at + 1,
          account: { login, type: this.users.includes(login) ? "User" : "Organization" },
        })),
      })),
    );
  }

  /** What a call without the token that works now gets. */
  refusal({ headers }: ServiceRequest): ServiceReply | undefined {
    return this.pair && headers.authorization === `Bearer ${this.pair.access}`
      ? undefined
      : { status: 401, body: { message: `Bad credentials ${headers.authorization}` } };
  }

  /** The person creates the App. Gives where the browser goes back to. */
  register(page: string): { back: string; manifest: Record<string, unknown>; action: string } {
    const text = page.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
    const action = /action="([^"]+)"/.exec(text)?.[1] as string;
    const manifest = JSON.parse(/value="(\{.*\})"/.exec(text)?.[1] as string);
    const code = random();
    this.#manifests.add(code);
    const state = new URL(action).searchParams.get("state");
    return { back: `${manifest.redirect_url}?code=${code}&state=${state}`, manifest, action };
  }

  /** The person signs in at the address. Gives where the browser goes back to. */
  signIn(address: string): string {
    const { searchParams } = new URL(address);
    const redirect = searchParams.get("redirect_uri") as string;
    const code = random();
    this.#codes.set(code, {
      challenge: searchParams.get("code_challenge") as string,
      redirect,
    });
    return `${redirect}?code=${code}&state=${searchParams.get("state")}`;
  }

  /** A new pair, which ends the one before. */
  newPair(): { access: string; refresh: string } {
    this.pair = { access: this.#give(`ghu_${random()}`), refresh: this.#give(`ghr_${random()}`) };
    return this.pair;
  }

  #give(value: string): string {
    this.given.push(value);
    return value;
  }

  #knows(form: URLSearchParams): void {
    if (form.get("client_id") !== this.client.id) throw new Error("Another App was named.");
  }

  #tokens({ body }: ServiceRequest): ServiceReply | "cut" | "hang" {
    const form = new URLSearchParams(body);
    this.#knows(form);
    const refuse = (error: string) => ({
      body: { error, error_description: `planted ${body}`, error_uri: "https://example.com" },
    });
    const secret = form.get("client_secret");
    const grant = form.get("grant_type");
    if (grant === "refresh_token") {
      if (secret !== null && secret !== this.client.secret) {
        return refuse("incorrect_client_credentials");
      }
      if (form.get("refresh_token") !== this.pair?.refresh) return refuse("bad_refresh_token");
    } else if (grant?.endsWith(":device_code")) {
      const next = this.waiting.shift();
      if (next) return { body: next };
    } else {
      const known = this.#codes.get(form.get("code") ?? "");
      this.#codes.delete(form.get("code") ?? "");
      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");
      if (secret !== this.client.secret) return refuse("incorrect_client_credentials");
      if (known?.challenge !== challenge || known.redirect !== form.get("redirect_uri")) {
        return refuse("bad_verification_code");
      }
    }
    const { access, refresh } = this.newPair();
    return this.onTokens({
      access_token: access,
      expires_in: 28_800,
      refresh_token: refresh,
      refresh_token_expires_in: 15_897_600,
      scope: "",
      token_type: "bearer",
    });
  }
}
