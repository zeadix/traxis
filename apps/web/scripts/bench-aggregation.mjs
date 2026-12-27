// From apps/web: node --experimental-strip-types scripts/bench-aggregation.mjs
// Optional codecs: point MESHOPT_PATH at a local meshoptimizer@0.19.0 install
// and DRACO_BENCH at the helper built as described in bench-draco.cpp.
// Only deterministic generated arrays are used. Output contains metrics only.
import { createRequire } from "node:module";
import { cpus, endianness, arch, platform, loadavg } from "node:os";
import { spawnSync } from "node:child_process";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import assert from "node:assert/strict";
import { partitionCloud, intersects, STRIDE } from "./cloudTiles.mjs";
import { SeriesEnvelope } from "../src/seriesEnvelope.ts";
import { downsample } from "../src/seriesValues.ts";

assert.equal(endianness(), "LE");
const environment = { node: process.version, cpu: cpus()[0].model, arch: arch(), os: platform(), load1min: loadavg()[0] };
const ms = () => performance.now();
function measure(fn) {
  let result = fn(-1);
  const elapsed = [];
  for (let n = 0; n < 5; n++) {
    const before = ms();
    result = fn(n);
    elapsed.push(ms() - before);
  }
  return { result, median: elapsed.sort((a,b) => a - b)[2] };
}

function curves() {
  const count = 1_000_000, width = 1200, samples = { times: [], values: [] };
  for (let i = 0; i < count; i++) {
    samples.times.push(i * 1000);
    samples.values.push(i % 4093 ? Math.sin(i * 0.03) : null);
  }
  const built = measure(() => new SeriesEnvelope(samples)), index = built.result;
  const end = samples.times.at(-1);
  const old = measure(() => downsample(samples.times, samples.values, width));
  const full = measure(() => { index.read(0, 200, width); return index.read(0, end, width); });
  const hit = measure(() => index.read(0, end, width));
  const pan = measure(n => index.read((n+1)*100_000, (n+1)*100_000 + end * 0.1, width));
  return { count, width, indexBytes: index.byteLength, buildMs: built.median,
    oldScanMs: old.median, fullMs: full.median, cachedMs: hit.median, pan10PercentMs: pan.median,
    oldPoints: old.result.t.length, fullPoints: full.result.t.length, panPoints: pan.result.t.length };
}

function cloud(count) {
  const raw = new Uint8Array(count * STRIDE);
  const f = new Float32Array(raw.buffer), u = new Uint32Array(raw.buffer);
  for (let i = 0; i < count; i++) {
    const beam = i % 64, angle = Math.floor(i / 64) * 2 * Math.PI / Math.ceil(count / 64);
    const r = 28 + 20 * Math.sin(beam / 12) + 9 * Math.sin(6 * angle) + 0.04 * Math.cos(i);
    f[i*5] = r * Math.cos(angle);
    f[i*5+1] = r * Math.sin(angle);
    f[i*5+2] = r * (beam - 21) / 156;
    u[i*5+3] = (beam * 5 + Math.floor(angle * 12)) % 256;
    u[i*5+4] = i;
  }
  return raw;
}

function codec(encode, decode) {
  return raw => {
    const packed = measure(() => encode(raw));
    const decoded = measure(() => decode(packed.result, raw.length));
    return { bytes: packed.result.length, output: decoded.result, encode: packed.median, decode: decoded.median };
  };
}

const codecs = { zstd: codec(raw => zstdCompressSync(raw), bytes => zstdDecompressSync(bytes)) };
const omitted = [];
if (process.env.MESHOPT_PATH) {
  const require = createRequire(import.meta.url);
  const { MeshoptEncoder: enc, MeshoptDecoder: dec } = require(process.env.MESHOPT_PATH);
  environment.meshoptimizer = require(process.env.MESHOPT_PATH + "/package.json").version;
  await Promise.all([enc.ready, dec.ready]);
  const pack = raw => enc.encodeVertexBuffer(raw, raw.length / STRIDE, STRIDE);
  const unpack = (bytes, n) => {
    const out = new Uint8Array(n);
    dec.decodeVertexBuffer(out, n / STRIDE, STRIDE, bytes);
    return out;
  };
  codecs.meshopt = codec(pack, unpack);
  codecs.meshoptZstd = codec(raw => zstdCompressSync(pack(raw)), (bytes,n) => unpack(zstdDecompressSync(bytes), n));
} else omitted.push("meshoptimizer");
if (process.env.DRACO_BENCH) {
  codecs.draco16 = raw => {
    const run = spawnSync(process.env.DRACO_BENCH, [String(raw.length)], { timeout: 10000, input: raw, maxBuffer: raw.length + 4096 });
    assert.equal(run.status, 0, run.error?.message ?? run.stderr?.toString());
    const split = run.stdout.indexOf(10);
    const [bytes, encode, decode] = run.stdout.toString("utf8", 0, split).split(" ").map(Number);
    return { bytes, encode, decode, output: run.stdout.subarray(split + 1) };
  };
} else omitted.push("draco");

const count = 100_000;
const source = cloud(count);
const view = { x0: 0, x1: 30, y0: -15, y1: 15 };
const plots = curves();
const results = [];
for (const cell of [0, 32, 16]) {
  const split = cell ? measure(() => partitionCloud(source, cell)) : { median: 0, result: [{ raw: source }] };
  const tiles = split.result;
  // Model 4 float32 bounds, byte offset, size, point count, checksum. No transport headers.
  const indexBytes = cell ? tiles.length * 32 : 0;
  for (const [name, run] of Object.entries(codecs)) {
    let archiveBytes = indexBytes, viewBytes = indexBytes, viewBlocks = 0, viewPoints = 0;
    let encodeMs = 0, decodeMs = 0, viewDecodeMs = 0, squared = 0, peak = 0;
    const seen = new Uint8Array(count);
    for (const tile of tiles) {
      const { raw } = tile;
      const { bytes, encode, decode, output } = run(raw);
      assert.equal(raw.byteLength, output.byteLength);
      if (name !== "draco16") assert.equal(Buffer.compare(raw, output), 0);
      const a = new DataView(raw.buffer, raw.byteOffset, raw.length);
      const b = new DataView(output.buffer, output.byteOffset, output.length);
      for (let j = 0; j < output.length; j += STRIDE) {
        const id = b.getUint32(j + 16, true);
        assert.equal(id, a.getUint32(j + 16, true));
        assert.equal(seen[id]++, 0);
        assert.equal(b.getUint32(j + 12, true), a.getUint32(j + 12, true));
        let d2 = 0;
        for (let k = j; k < j+12; k += 4) d2 += (a.getFloat32(k, true) - b.getFloat32(k, true)) ** 2;
        squared += d2;
        peak = Math.max(peak, d2);
      }
      archiveBytes += bytes;
      encodeMs += encode;
      decodeMs += decode;
      if (!cell || intersects(tile, view)) {
        viewBytes += bytes;
        viewDecodeMs += decode;
        viewBlocks++;
        viewPoints += raw.length / STRIDE;
      }
    }
    assert.ok(seen.every(n => n === 1) && Number.isFinite(squared));
    results.push({ name, cell, blocks: tiles.length, indexBytes, archiveBytes, viewBytes, viewBlocks, viewPoints,
      partitionMs: split.median, encodeMs, decodeMs, viewDecodeMs,
      rmsMm: Math.sqrt(squared/count)*1000, peakMm: Math.sqrt(peak)*1000 });
  }
}
console.log(JSON.stringify({ environment, omitted, plots, cloud: { count, view, rawBytes: source.length, results },
  notes: "Synthetic XYZI+ID. Milliseconds are sums of per-block medians over five runs after warmup. Draco native excludes process I/O. View bytes estimate includes the whole tile index, excludes network costs." },
  (_, v) => typeof v === "number" ? +v.toFixed(6) : v, 2));
