import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The icons of the Mac app: a part of Material Symbols. See docs/operator/mac-app-build.md#the-fonts. */

const COMMIT = "10ecc14790612ca8fd164e3f4ffe9c16fc50d5b7";
const SOURCE = `https://raw.githubusercontent.com/google/material-design-icons/${COMMIT}/variablefont/${encodeURIComponent("MaterialSymbolsOutlined[FILL,GRAD,opsz,wght].ttf")}`;
export const SYMBOLS_SHA256 = "f7837ba8573d9a7a74931618ced8307bc81f96d49af296bf6c8052c772ed5282";

/** The characters of the icons that `app/lib/symbols.dart` names, in order. */
export function symbolsOf(dart: string): number[] {
  return ordered([...dart.matchAll(/IconData\((0x[0-9a-f]+),/g)].map(([, code]) => Number(code)));
}

/** The whole font, downloaded once into a directory. Its digest is checked each time. */
export async function wholeSymbols(directory: string): Promise<string> {
  const path = join(directory, `material-symbols-${COMMIT.slice(0, 12)}.ttf`);
  mkdirSync(directory, { recursive: true });
  if (!existsSync(path)) {
    const response = await fetch(SOURCE, { redirect: "error" });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} for the font.`);
    writeFileSync(`${path}.new`, Buffer.from(await response.arrayBuffer()));
    renameSync(`${path}.new`, path);
  }
  const digest = createHash("sha256").update(readFileSync(path)).digest("hex");
  if (digest !== SYMBOLS_SHA256) {
    throw new Error(`${path} is not the pinned one: its SHA-256 is ${digest}. Delete it.`);
  }
  return path;
}

/** Writes a font with only some characters, by the tool that Flutter itself uses for icons. */
export function subset(tool: string, from: string, characters: readonly number[], to: string) {
  const input = characters.map((code) => `0x${code.toString(16)}`).join(" ");
  execFileSync(tool, [to, from], { input: `${input}\n`, stdio: ["pipe", "ignore", "inherit"] });
}

/** The characters of a font, from its table of glyphs, which has ranges of 16 bits (format 4). */
export function charactersOf(font: Buffer): number[] {
  const tables = Array.from({ length: font.readUInt16BE(4) }, (_, index) => 12 + index * 16);
  const entry = tables.find((at) => font.toString("latin1", at, at + 4) === "cmap");
  if (entry === undefined) throw new Error("The font names no characters.");
  const cmap = font.readUInt32BE(entry + 8);
  const found = new Set<number>();
  for (let index = 0; index < font.readUInt16BE(cmap + 2); index += 1) {
    const table = cmap + font.readUInt32BE(cmap + 8 + index * 8);
    if (font.readUInt16BE(table) !== 4)
      throw new Error("The font names characters in another way.");
    const ranges = font.readUInt16BE(table + 6);
    for (let at = table + 14; at < table + 14 + ranges; at += 2) {
      const [last, first] = [font.readUInt16BE(at), font.readUInt16BE(at + ranges + 2)];
      // The last range is only a mark of the end.
      for (let code = first; code <= last && code !== 0xffff; code += 1) found.add(code);
    }
  }
  return ordered(found);
}

const ordered = (codes: Iterable<number>) => [...codes].sort((one, other) => one - other);
