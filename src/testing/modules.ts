import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** Every file that a program loads, itself included. It finds only Node.js's own packages. */
export function loadedBy(entry: string): Set<string> {
  const loaded = new Set<string>();
  const load = (file: string) => {
    if (loaded.has(file)) return;
    loaded.add(file);
    const code = readFileSync(file, "utf8");
    // An import of types alone loads nothing.
    for (const [, name = ""] of code.matchAll(
      /^(?:import|export)\s(?!type\s)(?:[^;"]*\sfrom\s)?"([^"]+)";/gm,
    )) {
      if (name.startsWith(".")) load(resolve(dirname(file), name));
      else assert.match(name, /^node:/, file);
    }
  };
  load(entry);
  return loaded;
}
