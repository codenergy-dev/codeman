import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { subset, symbolsOf, wholeSymbols } from "../src/app-build/symbols.ts";

// Writes app/fonts/MaterialSymbols.ttf again, with only the icons that app/lib/symbols.dart names.
// The same icons give the same bytes. See docs/operator/mac-app-build.md#the-fonts.
//
//   node scripts/app-symbols.ts [Flutter's directory]

const app = fileURLToPath(new URL("../app/", import.meta.url));
const flutter = process.argv[2] ?? join(homedir(), ".flutter-3.50.4");
const tool = join(flutter, "bin/cache/artifacts/engine/darwin-x64/font-subset");
const work = mkdtempSync(join(tmpdir(), "codeman-symbols-"));
try {
  const whole = await wholeSymbols(join(app, "build", "fonts"));
  const characters = symbolsOf(readFileSync(join(app, "lib", "symbols.dart"), "utf8"));
  const made = join(work, "symbols.ttf");
  subset(tool, whole, characters, made);
  const path = join(app, "fonts", "MaterialSymbols.ttf");
  writeFileSync(path, readFileSync(made));
  process.stdout.write(`${characters.length} icons in ${path}\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
