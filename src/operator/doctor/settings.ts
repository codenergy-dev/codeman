import { ACCOUNTS, accountOf, PROVIDERS } from "../../inference/providers.ts";
import { declaredPool } from "../../pool.ts";
import {
  DEFAULTS,
  kindOf,
  parseSettings,
  profileSettings,
  resolveRun,
  SETTINGS_FILE,
  type SettingsLayer,
  SHARED_SETTINGS,
} from "../../settings.ts";
import { SERVICES, type ServiceName } from "../service-names.ts";
import { type Finding, finding } from "./findings.ts";
import type { Reading } from "./reasons.ts";

/** What the settings of a repository say, read by the code that Codeman's jobs read them with. */
export interface SettingsFacts {
  readonly findings: readonly Finding[];
  /** What the settings use, by the services that the vault knows. Undefined when they are wrong. */
  readonly uses?: readonly ServiceName[];
  /** The secrets and the variables that those services need. */
  readonly secrets: readonly string[];
  readonly variables: readonly string[];
  /** The members of the pool that the organization declares, itself included. */
  readonly pool?: readonly string[];
}

/** `shared` is the value of `CODEMAN_SETTINGS`, and `file` the repository's own. */
export function readSettings(
  owner: string,
  shared: Reading<string | undefined>,
  file: Reading<string | undefined>,
): SettingsFacts {
  const findings: Finding[] = [];
  const layer = (check: string, read: Reading<string | undefined>, source: string) => {
    if ("reason" in read) {
      findings.push(finding(check, read.reason));
      return undefined;
    }
    const { value: text } = read;
    const parsed = parseSettings(text ?? "", source);
    if (parsed.ok) {
      findings.push(finding(check, text === undefined ? "none" : "valid"));
      return parsed.value;
    }
    // The rest of the error quotes the settings, which nobody confirmed that they want to see.
    const line = /, line (\d+):/.exec(parsed.error)?.[1];
    findings.push(finding(check, "malformed", { line: Number(line ?? 1) }));
    return undefined;
  };
  const own = layer("settings.organization", shared, SHARED_SETTINGS);
  const other = layer("settings.repository", file, SETTINGS_FILE);
  const declared = own && declaredPool(owner, own.pool);
  const pooled = !declared ? "settings-wrong" : declared.ok ? "valid" : "itself-missing";
  findings.push(finding("settings.pool", pooled));
  const pool = declared?.ok ? { pool: declared.value.members } : {};
  if (!own || !other) {
    findings.push(finding("settings.model", "settings-wrong"));
    return { findings, secrets: [], variables: [], ...pool };
  }
  const used = providersOf([{}, {}, other, own]);
  findings.push(finding("settings.model", used.code));
  if (!used.providers) return { findings, secrets: [], variables: [], ...pool };
  const accounts = [...new Set(used.providers.map(accountOf))];
  const extra = Object.entries(PROVIDERS).flatMap(([name, { secrets }]) =>
    used.providers.includes(name) ? secrets.map(({ secret }) => secret) : [],
  );
  return {
    findings,
    uses: SERVICES.filter((service) => accounts.includes(service)),
    secrets: [...accounts.flatMap((name) => ACCOUNTS[name]?.secret ?? []), ...extra],
    variables: accounts.flatMap((name) =>
      (ACCOUNTS[name]?.variables ?? []).map(({ variable }) => variable),
    ),
    ...pool,
  };
}

/** The providers that serve the agent's runs, once the layers fit together and give a model. */
function providersOf(
  layers: readonly SettingsLayer[],
): { code: string; providers?: undefined } | { code: "complete"; providers: readonly string[] } {
  const top = resolveRun(layers);
  const profiled = profileSettings(layers);
  if (!top.ok || !profiled.ok) return { code: "do-not-fit" };
  const { model, provider } = top.value.settings;
  // A profile whose kind only its model's page tells counts as a language model's, as in `select`.
  if (model === "" && !profiled.value.some(({ profile }) => kindOf(profile) === "text")) {
    return { code: "no-model" };
  }
  const profiles = profiled.value.map(({ settings }) => settings.provider ?? DEFAULTS.provider);
  return {
    code: "complete",
    providers: [...new Set([...(model === "" ? [] : [provider]), ...profiles])],
  };
}
