import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, test } from "node:test";
import {
  CUT,
  captureOutput,
  LOG_BYTES,
  LOG_LINE_CHARS,
  LOG_LINES,
  PodLog,
  podSecrets,
  REDACTED,
} from "./log.ts";

const NOW = new Date("2026-12-11T22:40:00.000Z");
const STAMP = `${NOW.toISOString()} `;
const SECRET = "rpa_POD0SCOPED0KEY0123456789abcdef";
const OTHER = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** A log with the test's clock, without the time before each line. */
function lines(log: PodLog): string[] {
  return log
    .text()
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      assert.ok(line.startsWith(STAMP), line);
      return line.slice(STAMP.length);
    });
}

function podLog(secrets: string[] = [SECRET, OTHER], options = {}): PodLog {
  return new PodLog(secrets, { now: () => NOW, ...options });
}

describe("podSecrets", () => {
  test("takes the pod's key, the admin hash, the nonce, and any variable named as a secret", () => {
    const secrets = podSecrets({
      RUNPOD_API_KEY: SECRET,
      RUNPOD_POD_ID: "abc123podid",
      CODEMAN_ADMIN_SHA256: OTHER,
      CODEMAN_NONCE: "nonce-0123456789",
      CODEMAN_MODEL: "qwen2.5:0.5b",
      HF_TOKEN: "hf_abcdefghijklmnop",
      JUPYTER_PASSWORD: "password-of-jupyter",
      RUNPOD_SECRET_MINE: "my-own-secret-value",
      CODEMAN_KEY_ENCRYPTION_SECRET: "an-encryption-secret",
      PATH: "/usr/bin:/bin",
      KEYBOARD: "not-a-secret-at-all",
      EMPTY: "",
    });
    assert.deepEqual(
      secrets.sort(),
      [
        "an-encryption-secret",
        "hf_abcdefghijklmnop",
        "my-own-secret-value",
        "nonce-0123456789",
        "password-of-jupyter",
        OTHER,
        SECRET,
      ].sort(),
    );
  });
});

describe("PodLog", () => {
  test("keeps each line written, its time first, and only whole lines", () => {
    const log = podLog();
    log.write("stdout", "[codeman] Gateway listening on port 8080.\n[codeman] Rea");
    assert.deepEqual(lines(log), ["[codeman] Gateway listening on port 8080."]);
    log.write("stdout", Buffer.from("dy.\n"));
    log.write("stderr", "INFO vLLM started\r\n");
    assert.deepEqual(lines(log), [
      "[codeman] Gateway listening on port 8080.",
      "[codeman] Ready.",
      "INFO vLLM started",
    ]);
    assert.equal(log.size, 3);
  });

  test("replaces every secret before a line is kept, though split across writes", () => {
    const log = podLog();
    log.write("stdout", `key=${SECRET} hash=${OTHER.slice(0, 20)}`);
    log.write("stdout", `${OTHER.slice(20)} again ${SECRET}\n`);
    assert.deepEqual(lines(log), [`key=${REDACTED} hash=${REDACTED} again ${REDACTED}`]);
    assert.ok(!log.text().includes(SECRET.slice(0, 12)));
  });

  test("replaces a secret learned later, at each read too, and ignores short ones", () => {
    const log = podLog([]);
    const token = "run-token-0123456789abcdef";
    log.write("stdout", `before ${token}\n`);
    log.addSecret(token);
    log.addSecret("short");
    log.write("stdout", `after ${token} short\n`);
    assert.deepEqual(lines(log), [`before ${REDACTED}`, `after ${REDACTED} short`]);
  });

  test("decodes characters split across writes", () => {
    const log = podLog();
    const bytes = Buffer.from("café ✓\n");
    log.write("stdout", bytes.subarray(0, 4));
    log.write("stdout", bytes.subarray(4));
    assert.deepEqual(lines(log), ["café ✓"]);
  });

  test("keeps a progress bar's last state, not each redraw", () => {
    const log = podLog();
    log.write("stderr", "Downloading  10%\rDownloading  50%\rDownloading 100%\n");
    assert.deepEqual(lines(log), ["Downloading 100%"]);
    const long = podLog();
    // A bar that redraws past a line's bound before its line break keeps only its last state.
    for (let percent = 0; percent < 1_000; percent++)
      long.write("stderr", `\r${"#".repeat(20)} ${percent}`);
    long.write("stderr", "\n");
    assert.deepEqual(lines(long), [`${"#".repeat(20)} 999`]);
  });

  test("bounds its lines, oldest first", () => {
    const log = podLog([], { maxLines: 3 });
    for (let index = 1; index <= 5; index++) log.write("stdout", `line ${index}\n`);
    assert.deepEqual(lines(log), ["line 3", "line 4", "line 5"]);
  });

  test("bounds its bytes, oldest first, and drops a line larger than the whole bound", () => {
    const line = "x".repeat(100);
    const each = Buffer.byteLength(`${STAMP}${line}\n`);
    const log = podLog([], { maxBytes: each * 2 + 10, maxLineChars: 10_000 });
    for (let index = 0; index < 4; index++) log.write("stdout", `${line}\n`);
    assert.equal(log.size, 2);
    assert.ok(Buffer.byteLength(log.text()) <= each * 2 + 10);
    log.write("stdout", `${"y".repeat(500)}\n`);
    assert.equal(log.size, 2, "a line over the bound is not kept");
    assert.ok(!log.text().includes("y"));
  });

  test("cuts an overlong line after replacing its secrets", () => {
    const log = podLog([SECRET], { maxLineChars: 50 });
    log.write("stdout", `${"a".repeat(30)}${SECRET}${"b".repeat(100)}\n`);
    assert.deepEqual(lines(log), [
      `${`${"a".repeat(30)}${REDACTED}${"b".repeat(100)}`.slice(0, 50)}${CUT}`,
    ]);
  });

  test("cuts a line still being written without keeping part of a secret, and skips its rest", () => {
    // The secret straddles where the line would be cut: neither part of it is kept.
    for (const at of [40, 45, 49, 50, 51, 60]) {
      const log = podLog([SECRET], { maxLineChars: 50 });
      const start = `${"a".repeat(at)}${SECRET}${"b".repeat(200)}`;
      for (let index = 0; index < start.length; index += 7) {
        log.write("stdout", start.slice(index, index + 7));
      }
      log.write("stdout", `still the same line ${SECRET.slice(5)}\nnext\n`);
      const kept = lines(log);
      assert.equal(kept.length, 2, kept.join("\n"));
      assert.ok((kept[0] as string).endsWith(CUT));
      assert.ok((kept[0] as string).length <= 50 + CUT.length);
      assert.equal(kept[1], "next");
      for (let length = 6; length <= SECRET.length; length++) {
        assert.ok(!log.text().includes(SECRET.slice(0, length)), `${at}: a prefix leaks`);
        assert.ok(!log.text().includes(SECRET.slice(-length)), `${at}: a suffix leaks`);
      }
    }
  });

  test("keeps nothing of a line still being written that a secret starts, past a short bound", () => {
    const log = podLog([SECRET], { maxLineChars: 10 });
    log.write("stdout", `${SECRET}${SECRET.slice(0, 20)}`);
    log.write("stdout", `${"c".repeat(100)}\nnext\n`);
    // The cut falls within the first secret, so it moves before it: the line keeps nothing.
    assert.deepEqual(lines(log), [CUT, "next"]);
    assert.ok(!log.text().includes(SECRET.slice(0, 8)));
  });

  test("its defaults: a few thousand lines, a few MiB, lines of 8 KiB", () => {
    assert.equal(LOG_LINES, 5_000);
    assert.equal(LOG_BYTES, 4 * 2 ** 20);
    assert.equal(LOG_LINE_CHARS, 8_192);
    const log = podLog([]);
    for (let index = 0; index < LOG_LINES + 10; index++) log.write("stdout", `${index}\n`);
    assert.equal(log.size, LOG_LINES);
    assert.equal(lines(log)[0], "10");
  });
});

describe("captureOutput", () => {
  test("keeps what is written to a stream, which still writes it unchanged", () => {
    const stream = new PassThrough();
    let written = "";
    stream.on("data", (chunk: Buffer) => {
      written += chunk.toString("utf8");
    });
    const log = podLog();
    captureOutput(log, stream as unknown as NodeJS.WriteStream, "stdout");
    stream.write(`[codeman] Ready, key ${SECRET}.\n`);
    stream.write(Buffer.from("from a child\n"));
    assert.equal(written, `[codeman] Ready, key ${SECRET}.\nfrom a child\n`);
    assert.deepEqual(lines(log), [`[codeman] Ready, key ${REDACTED}.`, "from a child"]);
  });
});
