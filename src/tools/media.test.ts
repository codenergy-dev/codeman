import assert from "node:assert/strict";
import { test } from "node:test";
import { SAMPLES } from "../testing/fake-tools.ts";
import {
  extensionsText,
  FORMATS,
  formatOfPath,
  KIND_FORMATS,
  providerText,
  sniff,
  withExtension,
} from "./media.ts";

test("a file's format is read from its bytes", () => {
  for (const [name, bytes] of Object.entries(SAMPLES)) assert.equal(sniff(bytes), name);
  assert.equal(
    sniff(Buffer.from("\xff\xfb\x90\x00\x00\x00\x00\x00\x00\x00\x00\x00", "latin1")),
    "mp3",
  );
  assert.equal(sniff(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), undefined);
  assert.equal(
    sniff(Buffer.from("OggS\x00\x02\x00\x00\x00\x00\x00\x00vorbis", "latin1")),
    undefined,
  );
  assert.equal(sniff(Buffer.from("GIF89a")), undefined);
});

test("a path's extension names its format, and is swapped for the file's", () => {
  assert.equal(formatOfPath("docs/a.webp", KIND_FORMATS.image), "webp");
  assert.equal(formatOfPath("docs/a.JPEG", KIND_FORMATS.image), "jpeg");
  assert.equal(formatOfPath("docs/a.mp4", KIND_FORMATS.image), undefined);
  assert.equal(formatOfPath("docs.v2/a", KIND_FORMATS.image), undefined);
  assert.equal(formatOfPath("voice.ogg", KIND_FORMATS.speech), "opus");
  assert.equal(withExtension("docs/a.webp", "png"), "docs/a.png");
  assert.equal(withExtension("docs.v2/a", "png"), "docs.v2/a.png");
  assert.equal(extensionsText(["webp", "png", "jpeg"]), "`.webp`, `.png` or `.jpg`");
  assert.equal(FORMATS.glb.mediaType, "model/gltf-binary");
});

test("a third party's text loses its URLs, which may be signed links", () => {
  assert.equal(
    providerText("Failed:\nsee https://cdn.example/x?sig=abc and HTTP://a.b/c."),
    "Failed: see [a URL] and [a URL]",
  );
  assert.equal(providerText("x".repeat(400)).length, 300);
});
