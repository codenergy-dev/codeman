import assert from "node:assert/strict";
import * as fs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ManualClock } from "../testing/operator.ts";
import { temporaryPlace } from "../testing/vaults.ts";
import { Log, type LogFiles, MAX_LOG_BYTES } from "./log.ts";
import { ensureDirectory } from "./place.ts";

const LINE = { event: "operation", operation: "status", outcome: "done" } as const;

function newLog(t: Parameters<typeof temporaryPlace>[0], files?: LogFiles) {
  const place = temporaryPlace(t);
  ensureDirectory(place.directory);
  const clock = new ManualClock();
  const log = new Log(place, clock, files);
  const path = join(place.log, "broker.jsonl");
  return { place, clock, log, path };
}

test("L-3: the files are 0600 in a directory 0700, move on at 5 MiB, and are at most five", (t) => {
  const { place, log, path } = newLog(t);
  const umask = process.umask(0);
  try {
    assert.ok(log.write(LINE));
  } finally {
    process.umask(umask);
  }
  assert.equal(fs.lstatSync(place.log).mode & 0o777, 0o700);
  // Each round fills the file up to a few bytes less than a line.
  for (let round = 1; round <= 7; round += 1) {
    const { size } = fs.statSync(path);
    fs.appendFileSync(path, `${"x".repeat(MAX_LOG_BYTES - size - 20)}\n`);
    assert.ok(log.write({ ...LINE, generation: round }));
    assert.ok(fs.statSync(path).size < 1000, "the full file did not move");
  }
  const files = fs.readdirSync(place.log).sort();
  const older = [1, 2, 3, 4].map((index) => `broker.${index}.jsonl`);
  assert.deepEqual(files, [...older, "broker.jsonl"]);
  let total = 0;
  for (const name of files) {
    const { size, mode } = fs.statSync(join(place.log, name));
    assert.equal(mode & 0o777, 0o600);
    assert.ok(size <= MAX_LOG_BYTES);
    total += size;
  }
  assert.ok(total <= 25 * 1024 * 1024);
  assert.equal(log.lastGeneration(), 7);
});

test("L-1: the same safe read is written once a minute, with a count", (t) => {
  const { clock, log } = newLog(t);
  for (let call = 0; call < 10; call += 1) log.writeRepeated({ ...LINE, duration: call });
  log.writeRepeated({ ...LINE, outcome: "refused", code: "locked" });
  log.writeRepeated({ ...LINE, operation: "log" });
  assert.equal(log.recent().length, 3);
  clock.pass(59_000);
  log.flushRepeats();
  assert.equal(log.recent().length, 3);
  clock.pass(1_000);
  log.writeRepeated(LINE);
  const [latest, counted] = log.recent();
  assert.equal(latest?.count, undefined);
  assert.deepEqual([counted?.operation, counted?.count], ["status", 9]);
  log.writeRepeated(LINE);
  log.flushRepeats(true);
  assert.equal(log.recent()[0]?.count, 1);
});

test("V-12: the last generation is found in any file, whatever others wrote there", (t) => {
  const { place, log, path } = newLog(t);
  assert.equal(log.lastGeneration(), undefined);
  log.write({ event: "unlock", generation: 7 });
  fs.renameSync(path, join(place.log, "broker.1.jsonl"));
  log.write(LINE);
  assert.equal(log.lastGeneration(), 7);
  const junk = ['{"generation":"9"}', "{", '{"time":"x","event":"unlock","generation":9}', "\0"];
  fs.appendFileSync(path, `${junk.join("\n")}\n`);
  assert.equal(log.lastGeneration(), 7);
  assert.equal(log.recent().length, 2);
});

test("L-4: a log that cannot be written says so, and recovers", (t) => {
  let full = false;
  const files: LogFiles = {
    ...fs,
    writeSync: ((descriptor: number, bytes: Buffer, at: number, length: number) => {
      if (!full) return fs.writeSync(descriptor, bytes, at, length);
      // Part of the line goes out, then the disk is full.
      if (at > 0) throw Object.assign(new Error("full"), { code: "ENOSPC" });
      return fs.writeSync(descriptor, bytes, at, 10);
    }) as typeof fs.writeSync,
  };
  const { place, log, path } = newLog(t, files);
  assert.ok(log.write(LINE));
  full = true;
  assert.equal(log.write(LINE), false);
  full = false;
  assert.ok(log.write({ ...LINE, operation: "log" }));
  // The half line does not spoil the next one.
  assert.deepEqual(
    log.recent().map(({ operation }) => operation),
    ["log", "status"],
  );

  fs.chmodSync(path, 0o644);
  assert.equal(log.writable(), false);
  assert.equal(log.write(LINE), false);
  fs.chmodSync(path, 0o600);
  assert.equal(log.writable(), true);

  const real = join(place.directory, "real");
  fs.renameSync(path, real);
  fs.symlinkSync(real, path);
  assert.equal(log.write(LINE), false);
  fs.unlinkSync(path);
  fs.chmodSync(place.log, 0o755);
  assert.equal(log.write(LINE), false);
});
