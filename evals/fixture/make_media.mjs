#!/usr/bin/env node
// Generates the test material from spec.mjs with ffmpeg (testsrc2 + sine, no real footage).
//   node make_media.mjs [target folder]  default: ./media (gitignored)
// The capture time is in: MP4/MOV creation_time + timecode, WAV BWF timestamp, JPG EXIF,
// and in the file's modification date. Writes expected.json with the truth for the evals (without the extra clips).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CAMERAS, CLIPS, EXTRA, fileName, captureISO } from "./spec.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] || path.join(here, "media"));
const FONT = "/System/Library/Fonts/Supplemental/Arial.ttf";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-fixture-"));

const ff = (args) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);

function label(c, i) {
  const f = path.join(tmp, `label${i}.txt`);
  fs.writeFileSync(f, `${c.name}\nTag ${c.day}  ${c.time}  ${CAMERAS[c.cam].label}`);
  return `drawtext=fontfile=${FONT}:textfile=${f}:fontsize=28:fontcolor=white:box=1:boxcolor=black@0.6:x=20:y=20`;
}

// Insert minimal EXIF (DateTime + DateTimeOriginal) right after SOI
function addExif(file, iso) {
  const dt = Buffer.from(iso.slice(0, 19).replace("T", " ").replace(/-/g, ":") + "\0", "latin1"); // 20 bytes
  const t = Buffer.alloc(96);
  t.write("MM", 0, "latin1"); t.writeUInt16BE(42, 2); t.writeUInt32BE(8, 4);
  t.writeUInt16BE(2, 8);                                                                    // IFD0: 2 entries
  t.writeUInt16BE(0x0132, 10); t.writeUInt16BE(2, 12); t.writeUInt32BE(20, 14); t.writeUInt32BE(38, 18);
  t.writeUInt16BE(0x8769, 22); t.writeUInt16BE(4, 24); t.writeUInt32BE(1, 26); t.writeUInt32BE(58, 30);
  t.writeUInt32BE(0, 34);
  dt.copy(t, 38);
  t.writeUInt16BE(1, 58);                                                                   // Exif IFD: 1 entry
  t.writeUInt16BE(0x9003, 60); t.writeUInt16BE(2, 62); t.writeUInt32BE(20, 64); t.writeUInt32BE(76, 68);
  t.writeUInt32BE(0, 72);
  dt.copy(t, 76);
  const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), t]);
  const app1 = Buffer.alloc(4); app1.writeUInt16BE(0xffe1, 0); app1.writeUInt16BE(body.length + 2, 2);
  const jpg = fs.readFileSync(file);
  fs.writeFileSync(file, Buffer.concat([jpg.subarray(0, 2), app1, body, jpg.subarray(2)]));
}

const expected = [];
const all = [...CLIPS, ...EXTRA];
all.forEach((c, i) => {
  const cam = CAMERAS[c.cam];
  const dir = path.join(out, c.dir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, fileName(c));
  const iso = captureISO(c);
  const freq = 220 + 40 * i;

  if (cam.kind === "video") {
    ff(["-f", "lavfi", "-i", `testsrc2=size=${cam.w}x${cam.h}:rate=${cam.fps}:duration=${c.dur}`,
        "-f", "lavfi", "-i", `sine=frequency=${freq}:sample_rate=48000:duration=${c.dur}`,
        "-vf", label(c, i), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-shortest", "-metadata", `creation_time=${iso}`, "-timecode", `${c.time}:00`, file]);
  } else if (cam.kind === "audio") {
    const [h, m, s] = c.time.split(":").map(Number);
    ff(["-f", "lavfi", "-i", `sine=frequency=${freq}:sample_rate=${cam.rate}:duration=${c.dur}`,
        "-c:a", "pcm_s24le", "-write_bext", "1", "-metadata", `originator=${cam.label}`,
        "-metadata", `origination_date=${iso.slice(0, 10)}`, "-metadata", `origination_time=${c.time}`,
        "-metadata", `time_reference=${(h * 3600 + m * 60 + s) * cam.rate}`, file]);
  } else {
    ff(["-f", "lavfi", "-i", `testsrc2=size=${cam.w}x${cam.h}:rate=1`, "-frames:v", "1", "-vf", label(c, i), "-q:v", "3", file]);
    addExif(file, iso);
  }
  const t = new Date(iso);
  fs.utimesSync(file, t, t);
  if (CLIPS.includes(c)) expected.push({
    file: path.relative(out, file), name: c.name, camera: cam.label, kind: cam.kind, dir: c.dir,
    day: c.day, capture: iso, duration: c.dur ?? null, width: cam.w ?? null, height: cam.h ?? null,
    fps: cam.fps ?? null, offline: !!c.offline,
  });
  console.log(`${String(i + 1).padStart(2)}/${all.length}  ${path.relative(out, file)}`);
});

fs.writeFileSync(path.join(out, "expected.json"), JSON.stringify(expected, null, 1) + "\n");
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`Done: ${out}`);
