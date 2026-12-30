import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Writes images of the Mac app's screens, with a false core, and a page that shows them all. No
// window opens. See docs/operator/mac-app-build.md#see-the-screens.
//
//   node scripts/app-screens.ts [part of a walk's name, such as pt-BR-dark]

const app = fileURLToPath(new URL("../app/", import.meta.url));
const output = join(app, "build", "screens");
const flutter = join(homedir(), ".flutter-3.50.4", "bin", "flutter");
const only = process.argv[2];

if (only === undefined) rmSync(output, { recursive: true, force: true });
const { status } = spawnSync(
  flutter,
  [
    ...["--suppress-analytics", "--no-version-check", "test", "screens/screens.dart"],
    ...(only === undefined ? [] : ["--plain-name", only]),
  ],
  { cwd: app, stdio: ["ignore", "inherit", "inherit"] },
);
if (existsSync(output)) {
  writeFileSync(join(output, "index.html"), page());
  process.stdout.write(`${join(output, "index.html")}\n`);
}
process.exitCode = status ?? 1;

/** One section for each walk. The names come from app/screens/screens.dart. */
function page(): string {
  const walks = readdirSync(output, { withFileTypes: true }).filter((one) => one.isDirectory());
  const sections = walks.map(({ name }) => {
    const steps = readdirSync(join(output, name)).filter((file) => /^\d\d-/.test(file));
    const images = steps.map(
      (file) =>
        `<a href="${name}/${file}"><img src="${name}/${file}" alt="" loading="lazy">${file.slice(0, -4)}</a>`,
    );
    return `<h2 id="${name}">${name}</h2>\n<div>${images.join("\n")}</div>`;
  });
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Codeman's screens</title>
<style>
body { font: 15px system-ui; margin: 24px; background: #8a8a8a; color: #000 }
div { display: grid; grid-template-columns: repeat(auto-fill, minmax(420px, 1fr)); gap: 16px }
img { width: 100%; display: block; margin-bottom: 4px }
a { color: inherit }
</style>
<h1>Codeman's screens</h1>
<p>${walks.map(({ name }) => `<a href="#${name}">${name}</a>`).join(" · ")}</p>
${sections.join("\n")}
</html>
`;
}
