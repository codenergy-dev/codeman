import { CODEMAN_REPOSITORY } from "../../action.ts";
import { isPlainObject } from "../canonical.ts";
import { ServiceError } from "../errors.ts";
import { CLIENT_ID, LOGIN, textIn } from "../github.ts";
import type { Context } from "../operations.ts";
import { failure } from "../service-http.ts";
import { MOST_ORGANIZATIONS, MOST_REPOSITORIES } from "./findings.ts";
import type { App, PinnedCommit, Repository } from "./records.ts";
import { CODEMAN_FILE, templateVersion } from "./workflows.ts";

/**
 * What `doctor` reads of GitHub. Every path is written here, from names that GitHub itself gave:
 * the pages are in docs/web/github/.
 */

/** A list that GitHub gives in pages, and how many there are: more than those read when cut. */
export interface Listed<T> {
  readonly items: readonly T[];
  readonly total: number;
}

const REPOSITORY_NAME = /[A-Za-z0-9._-]{1,100}/;
const BRANCH = /[\x21-\x7e]{1,255}/;
/** GitHub says that a commit is on a branch by comparing the two. */
const ON_MAIN = ["behind", "identical"];

/** The accounts where the operator App is installed, and that the person may see. */
export async function installations(context: Context) {
  const listed = await pages(context, "/user/installations", {
    field: "installations",
    size: 100,
    most: MOST_ORGANIZATIONS,
  });
  return {
    ...listed,
    items: listed.items.map((one) => ({
      login: textIn(one.account, "login", LOGIN),
      isUser: isPlainObject(one.account) && one.account.type === "User",
      installation: numberIn(one, "id"),
    })),
  };
}

export async function repositories(
  context: Context,
  organization: string,
  installation: number,
): Promise<Listed<Repository>> {
  const listed = await pages(context, `/user/installations/${installation}/repositories`, {
    field: "repositories",
    // A repository takes some kilobytes, and an answer has at most 1 MiB.
    size: 50,
    most: MOST_REPOSITORIES,
  });
  const items = listed.items.map((one) => ({
    organization,
    name: textIn(one, "name", REPOSITORY_NAME),
    id: String(numberIn(one, "id")),
    ownerId: String(numberIn(one.owner, "id")),
    branch: textIn(one, "default_branch", BRANCH),
    isPrivate: one.private === true,
  }));
  return { ...listed, items };
}

/** The Apps of an organization, which only its owners may list. */
export async function appsOf(context: Context, organization: string): Promise<App[]> {
  const path = `/orgs/${encodeURIComponent(organization)}/installations`;
  const { items } = await pages(context, path, { field: "installations", size: 100, most: 200 });
  return items.map((one) => ({
    // GitHub's page marks it as one that may be missing.
    client: one.client_id === undefined ? "" : textIn(one, "client_id", CLIENT_ID),
    id: String(numberIn(one, "app_id")),
    onAll: one.repository_selection === "all",
    suspended: typeof one.suspended_at === "string",
    permissions: isPlainObject(one.permissions)
      ? Object.fromEntries(
          Object.entries(one.permissions).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : {},
  }));
}

/** The variables that reach a repository, by name. The repository's own is the one that counts. */
export function variables(context: Context, repository: Repository, from: "own" | "organization") {
  const field = "variables";
  // GitHub gives at most 30 variables a page.
  return named(context, repository, from, { field, size: 30, most: 120 }, (one) =>
    typeof one.value === "string" ? one.value : "",
  );
}

/** The names of the secrets that reach a repository. GitHub gives no value of one. */
export function secrets(context: Context, repository: Repository, from: "own" | "organization") {
  return named(context, repository, from, { field: "secrets", size: 100, most: 300 }, () => "");
}

async function named(
  context: Context,
  repository: Repository,
  from: "own" | "organization",
  about: Paged,
  read: (one: Record<string, unknown>) => string,
): Promise<Listed<readonly [name: string, value: string]>> {
  const list = from === "own" ? about.field : `organization-${about.field}`;
  const listed = await pages(context, `${pathOf(repository)}/actions/${list}`, about);
  const items = listed.items.flatMap((one) =>
    typeof one.name === "string" ? [[one.name, read(one)] as const] : [],
  );
  return { ...listed, items };
}

/** A file of the default branch; undefined when there is none. */
export function file(context: Context, repository: Repository, path: string) {
  return context.services.github.file(context, `${pathOf(repository)}/contents/${path}`);
}

/** A commit of Codeman as a repository pins it: whether it is on `main`, and its templates. */
export async function pinnedCommit(context: Context, commit: string): Promise<PinnedCommit> {
  const { github } = context.services;
  const codeman = `/repos/${CODEMAN_REPOSITORY}`;
  // The first page also has the changed files, which may be larger than an answer may be.
  const path = `${codeman}/compare/main...${commit}?per_page=1&page=2`;
  let compared: unknown;
  try {
    compared = await github.read(context, path);
  } catch (error) {
    if (error instanceof ServiceError && error.status === 404) return { place: "not-found" };
    throw error;
  }
  const status = isPlainObject(compared) ? compared.status : undefined;
  if (typeof status !== "string") throw failure("github", "unreadable");
  const template = `${codeman}/contents/templates/${CODEMAN_FILE.split("/").at(-1)}`;
  const text = await github.file(context, `${template}?ref=${commit}`);
  return {
    place: ON_MAIN.includes(status) ? "on-main" : "not-on-main",
    version: text === undefined ? undefined : templateVersion(text),
  };
}

function pathOf({ organization, name }: Repository): string {
  return `/repos/${encodeURIComponent(organization)}/${encodeURIComponent(name)}`;
}

interface Paged {
  readonly field: string;
  readonly size: number;
  readonly most: number;
}

async function pages(
  context: Context,
  path: string,
  { field, size, most }: Paged,
): Promise<Listed<Record<string, unknown>>> {
  const items: Record<string, unknown>[] = [];
  for (let page = 1; ; page += 1) {
    const answer = await context.services.github.read(
      context,
      `${path}?per_page=${size}&page=${page}`,
    );
    const found = isPlainObject(answer) ? answer[field] : undefined;
    if (!Array.isArray(found) || !found.every(isPlainObject)) throw failure("github", "unreadable");
    items.push(...found);
    const total = numberIn(answer, "total_count");
    // A page that is not full is the last one, whatever the total says.
    const isLast = items.length >= total || found.length < size;
    if (isLast || items.length >= most) {
      return { items: items.slice(0, most), total: isLast ? items.length : total };
    }
  }
}

function numberIn(value: unknown, name: string): number {
  const number = isPlainObject(value) ? value[name] : undefined;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 0) {
    throw failure("github", "unreadable");
  }
  return number;
}
