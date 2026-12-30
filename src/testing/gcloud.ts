import { execFile, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

/** The setup script as it is in the repository. */
export const SETUP_SCRIPT = fileURLToPath(new URL("../operator/google-setup.sh", import.meta.url));

/**
 * A `gcloud` for the setup script of the operator: it keeps a project in files, and knows only the
 * commands and the options that the script may use. It fails on any other, and on one that names
 * the pool, the provider or the account of Codeman's jobs, which are in the project too.
 */
const GCLOUD = String.raw`#!/bin/bash
set -u
cd "$FAKE" || exit 1
line="$*"
printf '%s\n' "$line" >> calls
count=$(($(cat count 2> /dev/null || echo 0) + 1))
echo "$count" > count
fail() { printf 'ERROR: (gcloud) %s\n' "$1" >&2; exit 1; }
[[ \${CLOUDSDK_CORE_DISABLE_PROMPTS:-} == 1 ]] || fail "INVALID_ARGUMENT: gcloud may ask a question that nobody sees"
[[ $count != "\${FAIL_AT:-0}" ]] || fail "\${FAIL_TEXT:-INTERNAL: planted failure}"

project="" pool="" file="" format="" issuer="" condition="" mapping="" role="" member=""
words=()
for word in "$@"; do
  case "$word" in
    --project=*) project=\${word#*=} ;;
    --workload-identity-pool=*) pool=\${word#*=} ;;
    --jwk-json-path=*) file=\${word#*=} ;;
    --format=*) format=\${word#*=} ;;
    --issuer-uri=*) issuer=\${word#*=} ;;
    --attribute-condition=*) condition=\${word#*=} ;;
    --attribute-mapping=*) mapping=\${word#*=} ;;
    --role=*) role=\${word#*=} ;;
    --member=*) member=\${word#*=} ;;
    --location=global | --condition=None | --display-name=*) ;;
    -*) fail "INVALID_ARGUMENT: $word" ;;
    *) words+=("$word") ;;
  esac
done
set -- "\${words[@]}"
[[ $1 == config || $project == my-project-1 || "$1 $2 \${3:-}" == "projects describe my-project-1" || "$1 $2 \${3:-}" == "projects add-iam-policy-binding my-project-1" ]] ||
  fail "the script named another project: $line"
[[ $pool == "" || $pool == codeman-operator ]] || fail "JOBS: $line"

# A change is refused while the owner's access did not apply yet.
changes() {
  [[ -e $1 ]] && fail "ALREADY_EXISTS: $1"
  may_change
}
may_change() {
  local left
  left=$(cat deny 2> /dev/null || echo 0)
  ((left == 0)) || { echo $((left - 1)) > deny; fail "\${DENY_TEXT:-PERMISSION_DENIED: planted}"; }
}
exists() { [[ -e $1 ]] || fail "NOT_FOUND: $1"; }
add_line() { grep -qxF -- "$2" "$1" 2> /dev/null || printf '%s\n' "$2" >> "$1"; }

case "$1 $2 \${3:-} \${4:-}" in
  "config get-value account ") echo owner@example.com ;;
  "projects describe my-project-1 ") echo 123456789012 ;;
  "services enable "*)
    may_change
    shift 2
    for api in "$@"; do add_line apis "$api"; done ;;
  "iam service-accounts describe codeman-operator@my-project-1.iam.gserviceaccount.com")
    exists account
    cat account ;;
  "iam service-accounts create codeman-operator")
    changes account
    echo > account ;;
  "projects add-iam-policy-binding my-project-1 ")
    may_change
    exists account
    [[ $member == serviceAccount:codeman-operator@my-project-1.iam.gserviceaccount.com ]] || fail "JOBS: $line"
    add_line roles "$role" ;;
  "iam service-accounts add-iam-policy-binding codeman-operator@my-project-1.iam.gserviceaccount.com")
    may_change
    exists account
    add_line binding "$role $member" ;;
  "iam workload-identity-pools describe codeman-operator")
    exists pool
    cat pool ;;
  "iam workload-identity-pools create codeman-operator")
    changes pool
    echo ACTIVE > pool ;;
  "iam workload-identity-pools providers describe")
    [[ $5 == vault ]] || fail "JOBS: $line"
    exists keys
    # Another vault's script uploads at the same moment.
    if [[ -e race ]]; then cp race keys; rm race; fi
    # Without uploaded keys, there is no such field.
    jwks=""
    if [[ -s keys ]]; then jwks=$(printf ', "jwksJson": "%s"' "$(sed 's/"/\\"/g' keys)"); fi
    printf '{"state": "%s", "disabled": %s, "attributeCondition": "%s", "attributeMapping": {"google.subject": "%s"}, "oidc": {"issuerUri": "%s"%s}}' \
      "$(cat state)" "$(cat disabled)" "$(cat condition)" "$(cat mapping)" "$(cat issuer)" "$jwks" ;;
  "iam workload-identity-pools providers create-oidc")
    [[ $5 == vault ]] || fail "JOBS: $line"
    exists pool
    changes keys
    cp "$file" keys
    echo ACTIVE > state
    echo false > disabled
    echo "$condition" > condition
    echo "\${mapping#google.subject=}" > mapping
    echo "$issuer" > issuer ;;
  "iam workload-identity-pools providers update-oidc")
    [[ $5 == vault ]] || fail "JOBS: $line"
    exists keys
    may_change
    # By "Delete all uploaded OIDC JWKs": an empty file, with the address to fetch the keys from.
    if [[ -s $file ]]; then
      [[ $issuer == "" ]] || fail "INVALID_ARGUMENT: $line"
      grep -q '"kid"' "$file" || fail "INVALID_ARGUMENT: no keys"
    else
      [[ $issuer == "$(cat issuer)" ]] || fail "INVALID_ARGUMENT: $line"
    fi
    cp "$file" keys
    # Another vault's script uploaded what it had read before this one.
    if [[ -e late ]]; then cp late keys; rm late; fi ;;
  *) fail "INVALID_ARGUMENT: $line" ;;
esac
`.replaceAll("\\$", "$");

/** A `curl` that only takes what the setup's command gives it, and gives the file `served`. */
const CURL = `#!/bin/bash
printf '%s\\n' "$*" >> "$FAKE/curls"
[[ $# == 4 && $1 == -fsSL && $2 == -o && $4 == https://raw.githubusercontent.com/* ]] || exit 2
[[ -e $FAKE/served ]] || exit 22
cp "$FAKE/served" "$3"
`;
/** For a Mac, which may have only the other name of it. */
const SHA256SUM = '#!/bin/bash\nexec shasum -a 256 "$@"\n';

const NOT_STATE = ["bin", "calls", "count", "curls", "deny", "home", "served"];

export interface ScriptRun {
  readonly code: number;
  readonly output: string;
  readonly errors: string;
}

/** A Google Cloud project, on which a script runs as in Cloud Shell. */
export class CloudShell {
  readonly #directory: string;

  constructor(t: TestContext) {
    this.#directory = mkdtempSync(join(tmpdir(), "cm-gcloud-"));
    t.after(() => rmSync(this.#directory, { recursive: true, force: true }));
    mkdirSync(join(this.#directory, "bin"));
    mkdirSync(join(this.#directory, "home"));
    this.#program("gcloud", GCLOUD);
    this.#program("curl", CURL);
    if (spawnSync("sha256sum", ["--version"]).error) this.#program("sha256sum", SHA256SUM);
  }

  #program(name: string, text: string): void {
    writeFileSync(join(this.#directory, "bin", name), text, { mode: 0o755 });
  }

  /** Runs the setup script with these arguments. `answers` are the lines that the person types. */
  run(
    args: readonly string[],
    env: Record<string, string> = {},
    answers = "y",
  ): Promise<ScriptRun> {
    return this.#bash([SETUP_SCRIPT, ...args], env, answers);
  }

  /** Runs a command that the person pasted, when the address that it downloads has this script. */
  paste(command: string, served?: string, answers = "y"): Promise<ScriptRun> {
    if (served !== undefined) this.set("served", served);
    return this.#bash(["-c", command], {}, answers);
  }

  #bash(args: string[], env: Record<string, string>, answers: string): Promise<ScriptRun> {
    this.set("count", "0");
    return new Promise((resolve) => {
      const child = execFile(
        "bash",
        args,
        {
          cwd: join(this.#directory, "home"),
          env: {
            PATH: `${join(this.#directory, "bin")}:${process.env.PATH}`,
            HOME: join(this.#directory, "home"),
            TMPDIR: join(this.#directory, "home"),
            FAKE: this.#directory,
            CODEMAN_PAUSE: "0",
            ...env,
          },
          timeout: 20_000,
        },
        (error, output, errors) =>
          resolve({ code: error ? Number(error.code ?? -1) : 0, output, errors }),
      );
      // A script that stops at its arguments ends without reading any answer.
      child.stdin?.on("error", () => {});
      child.stdin?.end(`${answers}\n`);
    });
  }

  /** What the project has, by the file that keeps it. */
  get state(): Record<string, string> {
    return Object.fromEntries(
      readdirSync(this.#directory)
        .filter((name) => !NOT_STATE.includes(name))
        .map((name) => [name, this.get(name)]),
    );
  }

  get keys(): Record<string, unknown>[] {
    // An empty file is a provider without uploaded keys.
    return JSON.parse(this.get("keys") || '{"keys": []}').keys;
  }

  get calls(): string[] {
    return this.#lines("calls");
  }

  /** What each call of `curl` was given. */
  get curls(): string[] {
    return this.#lines("curls");
  }

  #lines(name: string): string[] {
    const has = existsSync(join(this.#directory, name));
    return has ? this.get(name).trim().split("\n") : [];
  }

  /** What the script left in its own directories. */
  get leftovers(): string[] {
    return readdirSync(join(this.#directory, "home"));
  }

  get(name: string): string {
    return readFileSync(join(this.#directory, name), "utf8");
  }

  remove(name: string): void {
    rmSync(join(this.#directory, name));
  }

  set(name: string, text: string): void {
    writeFileSync(join(this.#directory, name), text);
  }
}
