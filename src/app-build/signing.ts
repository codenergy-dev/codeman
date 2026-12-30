import { execFileSync } from "node:child_process";
import { type Build, identifierOf, type Processor, type Program } from "./builds.ts";

/** What each program of the Mac app may do. See docs/operator/mac-app.md#the-entitlements. */

export type Entitlements = Readonly<Record<string, true | readonly string[]>>;

const SECURITY = "com.apple.security.";

/** The entitlements of a program, for one processor: exactly these, whoever signs. */
export function entitlementsOf(build: Build, program: Program, processor: Processor): Entitlements {
  const { group, team } = build;
  const groups: Entitlements = group === null ? {} : { [`${SECURITY}application-groups`]: [group] };
  if (program === "node") {
    const code = processor === "x64" ? "allow-unsigned-executable-memory" : "allow-jit";
    return {
      [`${SECURITY}app-sandbox`]: true,
      [`${SECURITY}inherit`]: true,
      [`${SECURITY}cs.${code}`]: true,
    };
  }
  if (program === "cli") {
    return {
      [`${SECURITY}app-sandbox`]: true,
      ...groups,
      ...(group === null ? { [`${SECURITY}temporary-exception.sbpl`]: [doorRule(build)] } : {}),
    };
  }
  return {
    [`${SECURITY}app-sandbox`]: true,
    ...groups,
    [`${SECURITY}network.client`]: true,
    [`${SECURITY}network.server`]: true,
    [`${SECURITY}files.user-selected.read-only`]: true,
    ...(team === null ? {} : { "keychain-access-groups": [`${team}.${build.id}`] }),
  };
}

/**
 * Whether a program gets the hardened runtime. It loads only libraries of its own team, and
 * Flutter's are the app's: signed by nobody, the app would not start with it.
 */
export function isHardened({ team }: Build, program: Program): boolean {
  return team !== null || program !== "app";
}

/**
 * Lets the CLI's entry of a development build connect to the socket in the app's container, and
 * do nothing else there. Only a program of a team can be in a group.
 */
function doorRule({ id }: Build): string {
  const path = `/Library/Containers/${id}/Data/run/broker.sock`.replaceAll(".", "[.]");
  return `(allow network-outbound (regex #"^/Users/[^/]+${path}$"))`;
}

const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function plistOf(values: Readonly<Record<string, string | true | readonly string[]>>) {
  const elementOf = (value: string | true | readonly string[]): string => {
    if (value === true) return "<true/>";
    if (typeof value === "string") return `<string>${escaped(value)}</string>`;
    return `<array>${value.map(elementOf).join("")}</array>`;
  };
  const items = Object.entries(values).map(
    ([key, value]) => `<key>${escaped(key)}</key>${elementOf(value)}`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>${items.join("")}</dict></plist>\n`;
}

/** Signs a file or a bundle, in place of the signature that it has. */
export function sign(
  path: string,
  { signer }: Build,
  about: { identifier?: string; entitlements?: string; hardened: boolean },
): void {
  const { identifier, entitlements, hardened } = about;
  execFileSync(
    "/usr/bin/codesign",
    [
      ...["--force", "--sign", signer],
      ...(hardened ? ["--options", "runtime"] : []),
      ...(identifier ? ["--identifier", identifier] : []),
      ...(entitlements ? ["--entitlements", entitlements] : []),
      path,
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
}

/** Reads back what a program was signed with, and throws when it is not exactly what it must be. */
export function checkSigned(
  path: string,
  build: Build,
  program: Program,
  processor: Processor,
): void {
  const read = (...options: string[]) =>
    execFileSync("/bin/sh", [
      "-c",
      'exec /usr/bin/codesign -d "$@" 2>&1',
      "codesign",
      ...["--architecture", processor === "x64" ? "x86_64" : "arm64"],
      ...options,
      path,
    ]).toString("utf8");
  const about = read("--verbose=2");
  const wrong = (what: string) => new Error(`${path}, for ${processor}, has ${what}.`);
  if (!about.includes(`\nIdentifier=${identifierOf(build, program)}\n`)) {
    throw wrong("another identifier");
  }
  if (/flags=0x[0-9a-f]+\([^)]*\bruntime\b/.test(about) !== isHardened(build, program)) {
    throw wrong("another runtime");
  }
  if (!about.includes(`\nTeamIdentifier=${build.team ?? "not set"}\n`)) {
    throw wrong("another team");
  }
  const xml = execFileSync(
    "/bin/sh",
    [
      "-c",
      '/usr/bin/codesign -d --architecture "$1" --entitlements - --xml "$2" 2>/dev/null | /usr/bin/plutil -convert json -o - -',
      "codesign",
      processor === "x64" ? "x86_64" : "arm64",
      path,
    ],
    { encoding: "utf8" },
  );
  const sorted = (value: object) => JSON.stringify(Object.entries(value).sort());
  if (sorted(JSON.parse(xml)) !== sorted(entitlementsOf(build, program, processor))) {
    throw wrong("other entitlements");
  }
}
