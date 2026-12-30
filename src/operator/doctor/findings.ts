import { readFileSync } from "node:fs";
import { docsAddress } from "../documentation.ts";
import type { Fields, Form } from "../forms.ts";
import { ADDRESS, COMMAND } from "../google-setup.ts";
import type { Text } from "../sentences.ts";
import { SERVICES, type ServiceName } from "../service-names.ts";

/**
 * What `doctor` finds. A finding has a check, a code and values, and no sentence: the sentences
 * are in `catalogue.json`, which each interface reads, so all of them say the same. See
 * docs/operator/doctor.md.
 */

export const STATUSES = ["good", "problem", "warning", "cannot-tell"] as const;
export type Status = (typeof STATUSES)[number];

interface Code {
  readonly status: Status;
  /** A sentence with the names of the finding's values between braces. */
  readonly text: Text;
  /** In place of the check's own, when this one has another effect or another fix. */
  readonly causes?: Text;
  readonly docs?: string;
}

export interface Check {
  /** What it is about, and not how it is: a problem has the same title. */
  readonly title: Text;
  /** What happens to a run when it is not good. */
  readonly causes: Text;
  /** The page and the section that fix it, as a path of the repository. */
  readonly docs: string;
  readonly codes: Readonly<Record<string, Code>>;
}

export const {
  note: CATALOGUE_NOTE,
  reasons: REASONS,
  checks: CHECKS,
} = JSON.parse(readFileSync(new URL("./catalogue.json", import.meta.url), "utf8")) as {
  /** What no check can say, and what does. */
  readonly note: { readonly text: Text; readonly docs: string };
  /** Why a check cannot tell, for any of them. The other codes belong to one check. */
  readonly reasons: Readonly<Record<string, Text>>;
  readonly checks: Readonly<Record<string, Check>>;
};

/** What goes under every report, with the address of its page. */
export const NOTE = { text: CATALOGUE_NOTE.text.en, docs: docsAddress(CATALOGUE_NOTE.docs) };

/** What a sentence names. The texts of a service are marked as untrusted when they leave. */
export interface Values {
  /** Secrets, variables and permissions, by the names that Codeman gives them. */
  readonly names?: readonly string[];
  readonly service?: ServiceName;
  readonly file?: string;
  readonly line?: number;
  readonly commit?: string;
  /** What a workflow file pins instead of a commit. */
  readonly ref?: string;
  /** The version of the templates that the file has, and the one that the commit expects. */
  readonly version?: number;
  readonly expected?: number;
  readonly organizations?: readonly string[];
  readonly repositories?: readonly string[];
  /** How many of a list were read, and how many there are. */
  readonly read?: number;
  readonly total?: number;
  /** What fixes it, when it is a command to paste in a shell, and where its script is read. */
  readonly command?: string;
  readonly source?: string;
}

export interface Finding extends Values {
  readonly check: string;
  readonly status: Status;
  readonly code: string;
}

/** A finding with a code of its check, or with a reason why the check cannot tell. */
export function finding(check: string, code: string, values: Values = {}): Finding {
  const status = CHECKS[check]?.codes[code]?.status ?? (REASONS[code] && "cannot-tell");
  if (!status || !CHECKS[check]) throw new TypeError(`No finding is called ${check} ${code}.`);
  return { check, status, code, ...values };
}

/** The sentence of a finding, with its names between braces. */
export function sentenceOf({ check, code }: Pick<Finding, "check" | "code">): string {
  return (CHECKS[check]?.codes[code]?.text ?? (REASONS[code] as Text)).en;
}

/** What a finding is about, what it causes and the address of its fix. */
export function aboutOf({ check, code }: Pick<Finding, "check" | "code">) {
  const { title, causes, docs, codes } = CHECKS[check] as Check;
  return {
    title: title.en,
    causes: (codes[code]?.causes ?? causes).en,
    docs: docsAddress(codes[code]?.docs ?? docs),
  };
}

/** The most repositories of one organization that are listed. */
export const MOST_REPOSITORIES = 200;
export const MOST_ORGANIZATIONS = 100;

const COUNT = { type: "integer", least: 0, most: 1_000_000 } as const;
/** The login of an organization or of a user. */
export const ACCOUNT: Form = { type: "untrusted", kind: "name", pattern: /[A-Za-z0-9_-]+/ };
export const REPOSITORY: Form = { type: "untrusted", kind: "name", pattern: /[A-Za-z0-9._/-]+/ };

const FINDING: Fields = {
  check: { type: "choice", of: Object.keys(CHECKS) },
  status: { type: "choice", of: STATUSES },
  code: {
    type: "choice",
    of: [
      ...new Set([
        ...Object.keys(REASONS),
        ...Object.values(CHECKS).flatMap(({ codes }) => Object.keys(codes)),
      ]),
    ],
  },
  names: {
    type: "list",
    of: { type: "text", max: 60, pattern: /[A-Za-z][A-Za-z_-]+/ },
    max: 20,
    optional: true,
  },
  service: { type: "choice", of: SERVICES, optional: true },
  file: { type: "untrusted", kind: "name", pattern: /[A-Za-z0-9._/-]+/, optional: true },
  line: { ...COUNT, optional: true },
  commit: { type: "text", max: 40, pattern: /[0-9a-f]{40}/, optional: true },
  ref: { type: "untrusted", kind: "name", optional: true },
  version: { ...COUNT, optional: true },
  expected: { ...COUNT, optional: true },
  organizations: { type: "list", of: ACCOUNT, max: MOST_ORGANIZATIONS, optional: true },
  repositories: { type: "list", of: REPOSITORY, max: MOST_REPOSITORIES * 10, optional: true },
  read: { ...COUNT, optional: true },
  total: { ...COUNT, optional: true },
  command: { ...COMMAND, optional: true },
  source: { ...ADDRESS, optional: true },
};

export const FINDINGS: Form = { type: "list", of: { type: "object", fields: FINDING }, max: 500 };
