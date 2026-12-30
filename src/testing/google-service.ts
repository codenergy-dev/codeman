import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { newPrivateKey, type publicJwk } from "../operator/google.ts";
import type { ServiceBroker, ServiceRequest } from "./services.ts";

export const DENIED = {
  status: 403,
  body: { error: { code: 403, status: "PERMISSION_DENIED", message: "planted" } },
};

/** A part of a signed token. */
export const part = (token: string, index: number) =>
  JSON.parse(Buffer.from(token.split(".")[index] as string, "base64url").toString());

/** Google's side: the keys that the provider has, and how long it refuses the new account. */
export class GoogleService {
  keys: ReturnType<typeof publicJwk>[] = [];
  refusals = 0;
  readonly signed: string[] = [];
  readonly given: string[] = [];
  /** What each token of the service account was asked for. */
  readonly scopes: string[][] = [];

  constructor(broker: ServiceBroker, project = "my-project-1") {
    const account = `codeman-operator@${project}.iam.gserviceaccount.com`;
    broker.services.on("POST sts.googleapis.com/v1/token", (call) => this.#exchange(call));
    broker.services.on("POST iamcredentials.googleapis.com/", ({ to, headers, body }) => {
      if (this.refusals > 0) {
        this.refusals -= 1;
        return DENIED;
      }
      const path = decodeURIComponent(to);
      assert.ok(path.endsWith(`/v1/projects/-/serviceAccounts/${account}:generateAccessToken`), to);
      if (headers.authorization !== `Bearer ${this.given.at(-1)}`) return { status: 401 };
      const { lifetime, scope } = JSON.parse(body);
      this.scopes.push(scope);
      assert.match(lifetime, /^\d+s$/);
      const expireTime = new Date(broker.clock.wall() + 3_600_000).toISOString();
      return { body: { accessToken: this.#give("ya29.access"), expireTime } };
    });
  }

  #give(start: string): string {
    this.given.push(`${start}-${newPrivateKey()}`);
    return this.given.at(-1) as string;
  }

  #exchange({ body }: ServiceRequest) {
    const form = body.startsWith("{")
      ? new Map<string, string>(Object.entries(JSON.parse(body)))
      : new Map(new URLSearchParams(body));
    const token = [...form.values()].find((value) => /^eyJ/.test(value)) as string;
    this.signed.push(token);
    const { kid, alg } = part(token, 0);
    const key = this.keys.find((one) => one.kid === kid);
    const [text, signature] = [token.slice(0, token.lastIndexOf(".")), token.split(".")[2]];
    const good =
      key &&
      alg === "ES256" &&
      verify(
        "sha256",
        Buffer.from(text),
        { key: createPublicKey({ format: "jwk", key: { ...key } }), dsaEncoding: "ieee-p1363" },
        Buffer.from(signature as string, "base64url"),
      );
    if (!good) return { status: 400, body: { error: "invalid_grant", error_description: token } };
    return { body: { access_token: this.#give("federated"), expires_in: 3600 } };
  }
}

/** The public key of a setup, as the script makes it from the command. */
export function keyOf(answer: Record<string, unknown> | undefined) {
  const [, x = "", y = ""] =
    / ([\w-]{43})\.([\w-]{43})(?: --remove [\da-f ]+)?$/.exec(String(answer?.command)) ?? [];
  const point = [x, y].map((one) => Buffer.from(one, "base64url"));
  const hash = createHash("sha256").update(Buffer.concat([Buffer.of(4), ...point]));
  const kid = hash.digest("hex").slice(0, 32);
  return { kty: "EC", alg: "ES256", use: "sig", kid, crv: "P-256", x, y } as ReturnType<
    typeof publicJwk
  >;
}
