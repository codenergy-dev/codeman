import type { GeneratorKind } from "../kinds.ts";
import { oneLine, truncate } from "../text.ts";

/**
 * The media the generators' tools write (decisions 9 and 14 of the plan for generators): decision
 * 9's formats from pods, and from OpenRouter what it returns when its type is on the allowlist.
 * A file's type is read from its bytes, never from what a server says it is.
 */
export interface MediaFormat {
  mediaType: string;
  /** The extension the tool writes it with. */
  extension: string;
  /** Other extensions a path may name it with. */
  aliases?: string[];
}

export const FORMATS = {
  webp: { mediaType: "image/webp", extension: ".webp" },
  png: { mediaType: "image/png", extension: ".png" },
  jpeg: { mediaType: "image/jpeg", extension: ".jpg", aliases: [".jpeg"] },
  mp4: { mediaType: "video/mp4", extension: ".mp4" },
  opus: { mediaType: "audio/ogg", extension: ".opus", aliases: [".ogg"] },
  mp3: { mediaType: "audio/mpeg", extension: ".mp3" },
  wav: { mediaType: "audio/wav", extension: ".wav" },
  glb: { mediaType: "model/gltf-binary", extension: ".glb" },
} as const satisfies Record<string, MediaFormat>;

export type FormatName = keyof typeof FORMATS;

/** The formats each kind's files may have. */
export const KIND_FORMATS: Readonly<Record<GeneratorKind, readonly FormatName[]>> = {
  image: ["webp", "png", "jpeg"],
  video: ["mp4"],
  speech: ["opus", "mp3", "wav"],
  music: ["opus", "mp3", "wav"],
  "3d": ["glb"],
};

/** The source images a tool reads from the work tree. */
export const SOURCE_FORMATS: readonly FormatName[] = ["webp", "png", "jpeg"];

/** The format of `bytes`, from their signature; undefined when none of `FORMATS` matches. */
export function sniff(bytes: Uint8Array): FormatName | undefined {
  const ascii = (from: number, to: number) =>
    Buffer.from(bytes.subarray(from, to)).toString("latin1");
  if (bytes.length < 12) return undefined;
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return "wav";
  if (ascii(4, 8) === "ftyp") return "mp4";
  if (ascii(0, 4) === "OggS" && ascii(0, 128).includes("OpusHead")) return "opus";
  if (ascii(0, 4) === "glTF") return "glb";
  if (ascii(0, 3) === "ID3") return "mp3";
  // An MPEG audio frame's sync word: eleven bits set.
  if (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0) return "mp3";
  return undefined;
}

/** The format a path's extension names among `formats`; undefined when it names none. */
export function formatOfPath(path: string, formats: readonly FormatName[]): FormatName | undefined {
  const dot = path.lastIndexOf(".");
  const extension = dot > path.lastIndexOf("/") ? path.slice(dot).toLowerCase() : "";
  return formats.find((name) => {
    const format: MediaFormat = FORMATS[name];
    return format.extension === extension || (format.aliases ?? []).includes(extension);
  });
}

/** `path` with the extension of `format`, in place of the one it has. */
export function withExtension(path: string, format: FormatName): string {
  const dot = path.lastIndexOf(".");
  const base = dot > path.lastIndexOf("/") ? path.slice(0, dot) : path;
  return `${base}${FORMATS[format].extension}`;
}

/** The extensions of `formats`, for a message: "`.webp`, `.png` or `.jpg`". */
export function extensionsText(formats: readonly FormatName[]): string {
  const names = formats.map((name) => `\`${FORMATS[name].extension}\``);
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`
    : (names[0] ?? "");
}

/**
 * A third party's text, as a tool's answer or the log may carry it: one line, short, and without
 * any URL, which may be a signed link that opens the media without a key.
 */
export function providerText(text: string, max = 300): string {
  return truncate(oneLine(text).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[a URL]"), max);
}
