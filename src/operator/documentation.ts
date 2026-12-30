import { CODEMAN_REPOSITORY } from "../action.ts";

/** Addresses of Codeman's own files on GitHub, for what the operator says to a person. */

/** A file as it is on a branch or at a commit. `path` is from the repository's root. */
export function fileAddress(path: string, ref: string): string {
  return `https://github.com/${CODEMAN_REPOSITORY}/blob/${ref}/${path}`;
}

/** A page of the documentation, such as `docs/operator/vault.md#the-password`. */
export function docsAddress(path: string): string {
  return fileAddress(path, "main");
}
