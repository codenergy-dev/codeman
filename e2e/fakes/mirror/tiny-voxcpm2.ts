import { fileURLToPath } from "node:url";
import { makeTiny, readCodeman } from "./seed.ts";

/**
 * Makes the tiny random VoxCPM2 in the mirror's volume, once, and writes the e2e manifest:
 * `node e2e/fakes/mirror/tiny-voxcpm2.ts <dir>`, without a network, after fill.ts (seed.ts).
 */

const [dir] = process.argv.slice(2);
if (!dir) throw new Error("Usage: node e2e/fakes/mirror/tiny-voxcpm2.ts <dir>");
const root = fileURLToPath(new URL("../../../", import.meta.url));
const made = await makeTiny(dir, await readCodeman(root), {
  script: `${root}generators/server/tiny_voxcpm2.py`,
  log: (text) => console.log(text),
});
console.log(made ? `Made the tiny random VoxCPM2 in ${dir}.` : `${dir} already holds it.`);
