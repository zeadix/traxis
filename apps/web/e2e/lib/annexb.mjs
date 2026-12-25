import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const stream = execFileSync("ffmpeg", [
  "-loglevel",
  "error",
  "-f",
  "lavfi",
  "-i",
  "testsrc2=size=64x48:rate=10",
  "-frames:v",
  "12",
  "-c:v",
  "libx264",
  "-tune",
  "zerolatency",
  "-x264-params",
  "aud=1:keyint=10:bframes=0",
  "-f",
  "h264",
  "-",
]);
const offsets = [];
for (let i = 0; i < stream.length - 5; i++) if (stream.readUInt32BE(i) === 1 && stream[i + 4] === 9) offsets.push(i);
assert.equal(offsets.length, 12);
export const packets = offsets.map((start, i) => Array.from(stream.subarray(start, offsets[i + 1])));
