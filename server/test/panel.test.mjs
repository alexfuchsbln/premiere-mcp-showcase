// Panel code that can be tested without Premiere (runs here in a sandbox instead of UXP)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import Auth from "../../plugin/auth.js";

const plugin = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "plugin");
const clips = vm.runInNewContext(fs.readFileSync(path.join(plugin, "clips.js"), "utf8") + "\n;({ captured })", {});

test("capture date from the XMP: attribute or element, as Premiere writes it", () => {
  assert.equal(clips.captured('<rdf:Description rdf:about=""\n   xmp:CreateDate="2025-06-10T09:00:00+02:00">'), "2025-06-10T09:00:00+02:00");
  assert.equal(clips.captured("<exif:DateTimeOriginal>2025-06-11T10:00:00</exif:DateTimeOriginal>"), "2025-06-11T10:00:00");
  assert.equal(clips.captured("<bext:originationDate>2025-06-12</bext:originationDate><bext:originationTime>08:15:00</bext:originationTime>"),
    "2025-06-12T08:15:00");
});

test("capture date cannot be faked via text in the XMP (e.g. a description)", () => {
  const xmp = '<dc:description>xmp:CreateDate="1999-01-01" foo xmp:CreateDate="1999-01-01"</dc:description>\n' +
    '<rdf:Description xmp:CreateDate="2025-06-10T09:00:00">';
  assert.equal(clips.captured(xmp), "2025-06-10T09:00:00");
  assert.equal(clips.captured('<dc:description> xmp:CreateDate="1999-01-01"</dc:description>'), null);
});

test("handshake only with secure randomness – no fallback to Math.random", () => {
  const src = fs.readFileSync(path.join(plugin, "auth.js"), "utf8");
  const without = vm.runInNewContext(src + "\n;BridgeAuth", {});
  const hs = without.clientHandshake("a".repeat(64), { hello: "premiere" }, 8787);
  assert.throws(() => hs.handle({ type: "challenge", nonce: "b".repeat(32) }), /secure randomness/);
  const withCrypto = Auth.clientHandshake("a".repeat(64), { hello: "premiere" }, 8787).handle({ type: "challenge", nonce: "b".repeat(32) });
  assert.match(withCrypto.reply.nonce, /^[0-9a-f]{32}$/);
});
