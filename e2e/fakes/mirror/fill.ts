import { fileURLToPath } from "node:url";
import { fill, readCodeman } from "./seed.ts";

/**
 * Fills the mirror's volume from the real hosts, once: `node e2e/fakes/mirror/fill.ts <dir>`.
 * The files are those of Codeman's manifest and `cpu` locks that the e2e generators need, each
 * checked by its SHA-256 before it is stored, and the indexes' pages of every locked wheel
 * (seed.ts). Nothing downloaded runs.
 */

const [dir] = process.argv.slice(2);
if (!dir) throw new Error("Usage: node e2e/fakes/mirror/fill.ts <dir>");
const codeman = await readCodeman(fileURLToPath(new URL("../../../", import.meta.url)));
const { downloaded, pages } = await fill(dir, codeman, { log: (text) => console.log(text) });
console.log(`${dir}: ${downloaded} files downloaded, ${pages} index pages read.`);
