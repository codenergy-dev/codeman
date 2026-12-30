import assert from "node:assert/strict";
import { dirname, relative } from "node:path";
import { test } from "node:test";
import { loadedBy } from "../testing/modules.ts";
import { testLaunch } from "../testing/operator.ts";
import { ownLaunch, SHARED_CODE } from "./clone.ts";
import { nodeOptions } from "./launch.ts";
import { placeIn } from "./place.ts";
import { checkProcess, checkTied, refusedVariable } from "./self-check.ts";

test("B-9: each variable of the broker page is refused, by its name only", () => {
  const refused = [
    ...["NODE_OPTIONS", "NODE_PATH", "NODE_V8_COVERAGE", "NODE_COMPILE_CACHE"],
    ...["DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH", "LD_PRELOAD", "LD_LIBRARY_PATH"],
    ...["NODE_TLS_REJECT_UNAUTHORIZED", "NODE_EXTRA_CA_CERTS", "NODE_USE_SYSTEM_CA"],
    ...["SSL_CERT_FILE", "SSL_CERT_DIR", "OPENSSL_CONF", "OPENSSL_MODULES"],
    ...["NODE_USE_ENV_PROXY", "HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"],
    "NODE_ANYTHING_NEW",
  ];
  for (const name of refused) {
    assert.equal(refusedVariable({ TERM: "x", [name]: "planted" }), name);
    assert.throws(
      () =>
        checkProcess({ [name]: "planted" }, { options: [], args: [] }, { options: [], args: [] }),
      (error: Error) => error.message.includes(name) && !error.message.includes("planted"),
    );
  }
  const harmless = { TERM: "x", LANG: "x", LC_ALL: "x", PWD: "/", __CF_USER_TEXT_ENCODING: "x" };
  assert.equal(refusedVariable(harmless), undefined);
});

test("B-9: any option but the expected ones is refused, and so is a missing one", () => {
  const options = nodeOptions(ownLaunch());
  const expected = { options, args: [] };
  checkProcess({}, { options, args: [] }, expected);
  const others = [
    [],
    options.slice(1),
    [...options, "--inspect"],
    ["--report-on-fatalerror", ...options],
    [...options].reverse(),
    options.map((option) => option.replace(/^--allow-fs-write=.*/, "--allow-fs-write=/")),
  ];
  for (const wrong of others) {
    assert.throws(() => checkProcess({}, { options: wrong, args: [] }, expected), /other options/);
  }
  assert.throws(() => checkProcess({}, { options, args: ["/elsewhere"] }, expected), /no argument/);
});

test("B-10: the options give back only the code and the vault's directory", () => {
  const { place, entry, args } = ownLaunch();
  assert.deepEqual(args, []);
  const code = entry.replace(/\/broker-main\.ts$/, "");
  const options = [
    "--disable-sigusr1",
    "--permission",
    `--allow-fs-read=${code}`,
    ...SHARED_CODE.map((path) => `--allow-fs-read=${path}`),
    `--allow-fs-read=${place.directory}`,
  ];
  const write = `--allow-fs-write=${place.directory}`;
  assert.deepEqual(nodeOptions(ownLaunch(), "darwin"), [...options, write]);
  assert.deepEqual(nodeOptions(ownLaunch(), "linux"), [
    ...options,
    "--allow-fs-read=/proc/sys/kernel/core_pattern",
    write,
  ]);
  assert.throws(() => nodeOptions(testLaunch(placeIn("/tmp/a*b"))), /asterisk/);
});

test("B-10: the files that the broker shares with the jobs are those that it loads", () => {
  const { entry } = ownLaunch();
  const loaded = loadedBy(entry);
  const own = dirname(entry);
  const shared = [...loaded].filter((file) => relative(own, file).startsWith(".."));
  assert.deepEqual([...SHARED_CODE].sort(), shared.sort());
});

test("B-9: the app's broker takes a pipe as its standard input, and nothing else", () => {
  const input = (kind: "pipe" | "socket" | "other") => ({
    isFIFO: () => kind === "pipe",
    isSocket: () => kind === "socket",
  });
  checkTied(input("pipe"));
  // Node.js makes its pipes between processes with these.
  checkTied(input("socket"));
  assert.throws(() => checkTied(input("other")), /only inside the Mac app/);
});
