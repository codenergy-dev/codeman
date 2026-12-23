import { posix } from "node:path";
import { type ChangeScope, narrow } from "./instructions.ts";
import { PREVIEW_STAGE, type Stage } from "./stages.ts";

/**
 * The preview stage presents the finished work in its task's own folder of `docs/preview/`, and
 * its report embeds the media it committed there: Codeman builds each link itself, pinned to the
 * commit, since the agent's own links render as text (docs/tasks/preview.md).
 */

/** Where every task's presentation lives. */
export const PREVIEW_ROOT = "docs/preview";

/** Files the issue shows inline: images, animated ones included. */
const IMAGES = new Set([".webp", ".png", ".jpg", ".jpeg", ".gif", ".avif"]);

/**
 * The kinds of media the issue shows as a link, named beside its size: the platform plays none
 * from the repository inline (decision 9 of the plan for generators). An SVG is a link too: the
 * platform may refuse it inline, and it may hold scripts. Other files are links with their size.
 */
const LINK_KINDS: Readonly<Record<string, string>> = {
  ".mp4": "video",
  ".m4v": "video",
  ".webm": "video",
  ".mov": "video",
  ".mkv": "video",
  ".ogv": "video",
  ".opus": "audio",
  ".ogg": "audio",
  ".oga": "audio",
  ".mp3": "audio",
  ".wav": "audio",
  ".m4a": "audio",
  ".aac": "audio",
  ".flac": "audio",
  ".glb": "3D model",
  ".gltf": "3D model",
  ".stl": "3D model",
  ".obj": "3D model",
  ".fbx": "3D model",
  ".usdz": "3D model",
  ".svg": "vector image",
  ".woff2": "font",
  ".woff": "font",
  ".ttf": "font",
  ".otf": "font",
};

/** A task's folder: named after its plan, such as `docs/preview/2026-12-06-add-rate-limiting`. */
export function previewPath(planPath: string): string {
  return `${PREVIEW_ROOT}/${posix.basename(planPath, ".md")}`;
}

/**
 * What a stage may change in a task: the preview stage's scope, narrowed to its task's folder, so a
 * task never changes another's presentation; any other stage's, as its contract says.
 */
export function stageChanges(stage: Stage, changes: ChangeScope, planPath: string): ChangeScope {
  if (stage !== PREVIEW_STAGE) return changes;
  return narrow(changes, { kind: "only", layers: [[`/${previewPath(planPath)}/**`]] });
}

/** A file of the task's folder on the branch, as the report may link it. */
export interface PreviewFile {
  /** Its page, pinned to a commit: a link to it shows the file as the platform renders it. */
  url: string;
  /** Its content, pinned to a commit: what an image shows. */
  raw: string;
  /** Its size in bytes, when the platform gives it. */
  size?: number | undefined;
}

/** The task's folder's files at one commit, by path relative to the folder. */
export type PreviewFiles = ReadonlyMap<string, PreviewFile>;

/**
 * The Markdown that stands for one link of the report, when it names a file of the task's folder:
 * an image inline, any other link as a link to the file's page, with its kind of media, for a
 * video, an audio file or a 3D model, and its size. The text is the agent's, made inert by
 * `inert`; the URL is Codeman's own. Undefined leaves the link to the safe renderer.
 */
export function previewLink(
  files: PreviewFiles,
  link: { image: boolean; label: string; target: string },
  inert: (text: string) => string,
): string | undefined {
  const path = relativePath(link.target);
  const file = path === undefined ? undefined : files.get(path);
  if (!path || !file) return undefined;
  const label = inert(link.label.trim() || posix.basename(path));
  if (IMAGES.has(posix.extname(path).toLowerCase()) && link.image) {
    return `![${label}](${file.raw})`;
  }
  const about = [
    LINK_KINDS[posix.extname(path).toLowerCase()],
    file.size === undefined ? undefined : sizeText(file.size),
  ].filter((part) => part !== undefined);
  return `[${label}](${file.url})${about.length > 0 ? ` (${about.join(", ")})` : ""}`;
}

/**
 * A link's target as a path inside the task's folder: relative, without `..`, a scheme, a query or
 * a fragment. Undefined for anything else.
 */
function relativePath(target: string): string | undefined {
  const text = target.trim().replace(/^\.\//, "");
  if (text === "" || /^[a-z][a-z0-9+.-]*:|^\/|[?#\\]/i.test(text)) return undefined;
  if (!/^[A-Za-z0-9._/-]+$/.test(text)) return undefined;
  const segments = text.split("/");
  if (segments.some((part) => part === "" || part === "." || part === "..")) return undefined;
  return text;
}

/** A size for people: bytes, KB or MB. */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
