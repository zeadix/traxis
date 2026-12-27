// Validate the synthetic 9 × 1080p15 benchmark using the viewer's real XVP
// frame index. Only counts and digests go into the performance evidence.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { initSync, XvpPackage } from "../../apps/web/src/wasm-pkg/xv_wasm.js";

const root = process.argv[2];
if (!root) throw Error("Usage: node tests/synth/check-distinct-cameras.mjs DIRECTORY");
const read = name => readFileSync(join(root, name));
const hash = data => createHash("sha256").update(data).digest("hex");
const fps = 15;
const frames = fps * 14;
const manifest = JSON.parse(read("manifest.json"));
assert.equal(Object.keys(manifest.videoPages ?? {}).length, 0, "Unexpected shared video page hints");

// Convert the length prefixes on our own buffers to Annex B start codes.
function annexB(input) {
  const data = Buffer.from(input);
  for (let pos = 0; pos < data.length;) {
    const size = data.readUInt32LE(pos);
    assert.ok(size && pos + 4 + size <= data.length, "Malformed NAL unit");
    data.writeUInt32BE(1, pos);
    pos += 4 + size;
  }
  return data;
}

async function decode(stream) {
  // Drain hashes while writing the input. A synchronous pipe can stall once
  // ffmpeg's stdout and stdin buffers are both full.
  const report = await new Promise((resolve, reject) => {
    const child = execFile("ffmpeg", [
      "-nostdin", "-v", "error", "-xerror", "-threads", "2", "-f", "h264", "-i", "pipe:0",
      "-vsync", "0", "-threads", "1", "-f", "framehash", "-hash", "sha256", "pipe:1",
    ], { encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" },
    (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.on("error", reject);
    child.stdin.end(stream);
  });
  assert.match(report, /^#dimensions 0: 1920x1080$/m);
  const digests = report.split("\n").filter(line => line.startsWith("0,")).map(line => {
    const [, , , , length, digest] = line.split(/,\s*/);
    assert.equal(Number(length), 1920 * 1080 * 3 / 2);
    assert.match(digest, /^[0-9a-f]{64}$/);
    return digest;
  });
  assert.equal(digests.length, frames);
  return digests;
}

initSync({ module: readFileSync(new URL("../../apps/web/src/wasm-pkg/xv_wasm_bg.wasm", import.meta.url)) });
const index = read("index.bin");
const pkg = new XvpPackage(index);
try {
  const streams = JSON.parse(pkg.tracks_json());
  const channels = JSON.parse(pkg.channels_json()).filter(c => c.kind === "video");
  const cameras = streams.filter(t => t.kind === "video");
  assert.equal(channels.length, 9);
  assert.equal(cameras.length, 9);
  const pictures = new Set();
  const pages = new Set();
  const tracks = [];
  const page = 65536;
  for (const { id, codec } of cameras) {
    assert.equal(codec, "avc");
    assert.equal(pkg.frame_count(id), frames);
    const first = pkg.frame_first(id);
    const path = JSON.parse(pkg.frame_range_for_frame(first)).path;
    assert.match(path, /^tracks\/track-\d{3}-pack-00000\.bin$/);
    const pack = read(path);
    pkg.add_pack(path, pack);
    // Independently scan every aligned full page, even if hints are absent.
    for (let at = 0; at + page <= pack.length; at += page) {
      const digest = hash(pack.subarray(at, at + page));
      assert(!pages.has(digest), "Duplicate aligned video page");
      pages.add(digest);
    }
    const nals = [annexB(pkg.video_extradata(id))];
    for (let i = 0; i < frames; i++) {
      // Match the WASM binding's nearest representable JS nanosecond value.
      assert.equal(pkg.frame_pts(first + i), pkg.start_time_ns() + Math.round(i * 1e9 / fps));
      nals.push(annexB(pkg.video_frame_alone(first + i)));
    }
    const digests = await decode(Buffer.concat(nals));
    for (const digest of digests) {
      assert(!pictures.has(digest), "Repeated decoded picture within or across cameras");
      pictures.add(digest);
    }
    tracks.push({
      id, topic: channels.find(c => c.trackId === id).topic, packBytes: pack.length,
      packSha256: hash(pack), decodedFrames: digests.length, sequenceSha256: hash(digests.join("")),
    });
  }
  const videoBytes = tracks.reduce((sum, t) => sum + t.packBytes, 0);
  console.log(JSON.stringify({
    sourceSha256: manifest.source.full_sha256, indexSha256: hash(index),
    stateTrack: streams.find(t => t.kind === "state").id,
    codec: "avc", width: 1920, height: 1080, fps, framesPerCamera: frames,
    videoBytes, videoPackMbps: videoBytes * 8 / (frames / fps) / 1e6,
    uniqueDecodedFrames: pictures.size, uniqueFullPages: pages.size,
    duplicateFullPages: 0, sharedPageHints: 0, tracks,
  }, null, 2));
} finally {
  pkg.free();
}
