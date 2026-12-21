import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentFiles } from "../tools/generators.ts";

/** For the generators' tools' tests: a log that says nothing. */
export const quiet = { info() {}, warning() {}, error() {} };

/** The first bytes of a file of each format, padded to 32. */
export const SAMPLES = {
  png: Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
  jpeg: Buffer.concat([Buffer.from("ffd8ffe000104a464946", "hex"), Buffer.alloc(22)]),
  webp: Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00", "latin1"),
  wav: Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00", "latin1"),
  mp4: Buffer.from("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2", "latin1"),
  opus: Buffer.from(
    "OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00\x00\x00OpusHead",
    "latin1",
  ),
  glb: Buffer.from("glTF\x02\x00\x00\x00\x40\x00\x00\x00JSON", "latin1"),
  mp3: Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00\xff\xfb\x90\x00", "latin1"),
} as const;

/** A work tree in a temporary directory, as `AgentFiles` reads and writes it. */
export function tempFiles(): AgentFiles & { root: string } {
  const root = mkdtempSync(join(tmpdir(), "codeman-tools-"));
  return {
    root,
    read: (path, maxBytes) => {
      const file = join(root, path);
      if (!existsSync(file)) return undefined;
      const bytes = readFileSync(file);
      return bytes.length > maxBytes ? undefined : bytes;
    },
    write: (path, bytes) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), bytes);
    },
  };
}
