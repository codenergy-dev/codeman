import type { ServiceName } from "./service-names.ts";

/**
 * The fields of the services' answers that hold a credential, or may hold one, by their
 * documentation. Each has the page that says it, in docs/web/. The same table, with the reasons, is
 * in docs/operator/sensitive-fields.md, and a test compares the two.
 *
 * It covers what the operator reads. An operation that reads something else adds its fields here.
 */
export const SENSITIVE_FIELDS: Readonly<
  Record<ServiceName, readonly { readonly field: string; readonly page: string }[]>
> = {
  github: [
    { field: "access_token", page: "github/generating-a-user-access-token-for-a-github-app.md" },
    { field: "refresh_token", page: "github/generating-a-user-access-token-for-a-github-app.md" },
    { field: "device_code", page: "github/generating-a-user-access-token-for-a-github-app.md" },
    { field: "client_secret", page: "github/rest-api-endpoints-for-github-apps.md" },
    { field: "webhook_secret", page: "github/rest-api-endpoints-for-github-apps.md" },
    { field: "pem", page: "github/rest-api-endpoints-for-github-apps.md" },
    {
      field: "temp_clone_token",
      page: "github/rest-api-endpoints-for-github-app-installations.md",
    },
    { field: "download_url", page: "github/rest-api-endpoints-for-repository-contents.md" },
  ],
  google: [
    { field: "access_token", page: "google-cloud/method-token.md" },
    { field: "access_boundary_session_key", page: "google-cloud/method-token.md" },
    {
      field: "accessToken",
      page: "google-cloud/method-projects-serviceaccounts-generateaccesstoken.md",
    },
  ],
  openrouter: [
    { field: "key", page: "openrouter/create-a-new-api-key.md" },
    { field: "label", page: "openrouter/get-current-api-key.md" },
  ],
  runpod: [{ field: "env", page: "runpod/get-a-pod.md" }],
  salad: [
    { field: "environment_variables", page: "salad/get-container-group.md" },
    { field: "api_token", page: "salad/get-container-group.md" },
    { field: "api_key", page: "salad/get-container-group.md" },
    { field: "ingestion_key", page: "salad/get-container-group.md" },
    { field: "token", page: "salad/get-container-group.md" },
    { field: "password", page: "salad/get-container-group.md" },
    { field: "headers", page: "salad/get-container-group.md" },
  ],
};

/** What takes the place of a sensitive field's value: it says only that there is one. */
export const HIDDEN = "[hidden]";

const names = new Set(
  Object.values(SENSITIVE_FIELDS).flatMap((fields) => fields.map(({ field }) => ownName(field))),
);

/**
 * Whether a field has the name of a sensitive one, in the spelling of any service: `accessToken`,
 * `access_token` or `access-token`. The service does not matter, since one answer may be of several.
 */
export function isSensitive(name: string): boolean {
  return names.has(ownName(name));
}

/** The name as an operation would declare it. */
function ownName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replaceAll("_", "-")
    .toLowerCase();
}
