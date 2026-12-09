import { openRouterCheck } from "./openrouter-check.ts";

/**
 * `node e2e/live/openrouter.ts [--kinds=image,video,speech]`, with an OpenRouter API key whose
 * remaining limit is at most 1 USD in `CODEMAN_OPENROUTER_CHECK_KEY`: generates real media, which
 * costs money. The kinds may come from `CODEMAN_OPENROUTER_CHECK_KINDS` instead. See
 * docs/development/e2e/openrouter-check.md.
 *
 * SIGINT and SIGTERM stop the check: the job running is left to OpenRouter, within the key's
 * limit. Exits 0 when every kind passes, 1 otherwise, 2 on a wrong input.
 */

const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stop.abort());
// An error no part of the check awaited: its message may name a URL, so it is not printed.
let stray = false;
const strayError = () => {
  stray = true;
  stop.abort();
};
process.on("uncaughtException", strayError);
process.on("unhandledRejection", strayError);

const code = await openRouterCheck({
  argv: process.argv.slice(2),
  env: process.env,
  write: (line) => console.log(line),
  signal: stop.signal,
}).catch(() => {
  console.log("[openrouter-check] done result=fail");
  return 1;
});
if (stray) console.log("[openrouter-check] stray-error result=fail");
process.exit(stray && code === 0 ? 1 : code);
