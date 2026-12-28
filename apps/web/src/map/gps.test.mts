import assert from "node:assert/strict";
import { test } from "node:test";
import { gpsAt, gpsIndex, gpsCandidates, gpsFields, gpsHeadingUnit, gpsTrack, gpsWindowNs } from "./gps.ts";
import { decodeGpsMessage, gpsPage, readGpsPoint } from "./gpsDecode.ts";
import { gpsRange, gpsRequest, joinGpsTrack, readGpsRange, subscribeGps } from "./gpsReader.ts";

const nav = { id: 1, encoding: "cdr", topic: "/gps", schemaName: "sensor_msgs/msg/NavSatFix" };
const json = { id: 2, encoding: "json", topic: "/pose", paths: ["position.Lat", "position.LNG", "position.height_m", "heading_rad", "speed", "quality"] };
const proto = { id: 3, encoding: "protobuf", topic: "/nav", schemaName: "foxglove.LocationFix" };
const manual = { id: 4, encoding: "json", topic: "/raw", paths: ["custom.north", "custom.east"] };
const request = gpsRequest(json, { channel: 2 }, 0, 100);
const example = { position: { Lat: 0, LNG: -73.01, height_m: 6 }, heading_rad: .2, speed: 4, quality: 0 };
const asBase64 = data => btoa(JSON.stringify(data));
const asBytes = data => new TextEncoder().encode(JSON.stringify(data));
const flush = () => new Promise(resolve => setImmediate(resolve));

test("GPS candidates rank types before topic hints and require a coordinate pair from the same object", () => {
  const hint = { ...manual, topic: "/GPS/raw" };
  const neither = { ...json, paths: ["origin.lat", "destination.lng"] };
  const ambiguous = { ...json, paths: ["a.lat", "a.lng", "b.lat", "b.lng"] };
  const media = ["video", "image", "audio", "pointcloud"].map(kind => ({ ...nav, kind }));
  assert.deepEqual(gpsCandidates([manual, hint, json, nav, proto, ...media]), [nav, proto, json, hint]);
  assert.deepEqual(gpsFields(neither), {});
  assert.deepEqual(gpsFields(ambiguous), {});
  assert.deepEqual(gpsFields(hint), {});
  assert.deepEqual(gpsFields({ ...proto, schemaName: "custom.LocationFix" }), {});
  assert.deepEqual(gpsFields({ ...nav, schemaName: "custom_msgs/msg/NavSatFix" }), {});
  assert.deepEqual(gpsFields(json), {
    lat: "position.Lat", lon: "position.LNG", alt: "position.height_m", heading: "heading_rad", speed: "speed", quality: "quality",
  });
  assert.equal(gpsHeadingUnit(json), "rad");
  assert.equal(gpsHeadingUnit(proto), "rad");
});

test("manual paths are trimmed, support arrays and never invent coordinates or optional values", () => {
  const req = gpsRequest(manual, { channel: 4, fields: { lat: " fix[0].north  ", lon: "fix.0.east", quality: "q", speed: "" } }, 0, 2);
  const point = readGpsPoint(req, { fix: [{ north: 0, east: 0 }], q: 0 }, 1);
  assert.deepEqual(point, { lat: 0, lon: 0, t: 1, quality: 0 });
  for (const north of [NaN, Infinity, "1", null, 91, -91, undefined]) {
    assert.equal(readGpsPoint(req, { fix: [{ north, east: 0 }] }, 1), undefined);
  }
  assert.equal(readGpsPoint(req, { fix: [{ north: 0, east: 181 }] }, 1), undefined);
  assert.equal(readGpsPoint(req, { fix: [{ north: 0 }] }, 1), undefined);
  assert.equal(readGpsPoint(req, { fix: [{ north: 0, east: 1 }] }, NaN), undefined);
});

function navBytes(ros1, status) {
  const bytes = new Uint8Array(128);
  const view = new DataView(bytes.buffer);
  if (!ros1) view.setUint8(1, 1);
  view.setUint32(12, 3, true);
  bytes.set([65, 66, 0], 16);
  view.setInt8(19, status);
  let pos = ros1 ? 22 : 28;
  for (const n of [33.2, -111, NaN, 9, 0, 0, 0, 4, 0, 0, 0, 1]) {
    view.setFloat64(pos, n, true);
    pos += 8;
  }
  view.setUint8(pos, 2);
  return bytes.subarray(0, pos + 1);
}

test("ROS1 and ROS2 NavSatFix preserve equator/status 0, reject no-fix and extract horizontal accuracy", () => {
  for (const ros1 of [false, true]) {
    const req = gpsRequest({ ...nav, encoding: ros1 ? "ros1" : "cdr" }, { channel: 1 }, 0, 2);
    const data = decodeGpsMessage(navBytes(ros1, 0), req);
    assert.deepEqual(readGpsPoint(req, data, 1), { lat: 33.2, lon: -111, t: 1, quality: 0, accuracy: 3 });
    assert.equal(readGpsPoint(req, decodeGpsMessage(navBytes(ros1, -1), req), 1), undefined);
    assert.throws(() => decodeGpsMessage(navBytes(ros1, 0).subarray(0, 34), req));
    assert.deepEqual(readGpsPoint(req, { ...data, latitude: 0, position_covariance_type: 0 }, 1),
      { lat: 0, lon: -111, t: 1, quality: 0 });
  }
});

function double(n) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, n, true);
  return [...new Uint8Array(view.buffer)];
}

test("LocationFix reads protobuf doubles, packed covariance, radians and optional horizontal velocity", () => {
  const req = gpsRequest(proto, { channel: 3 }, 0, 100);
  const wire = Uint8Array.from([
    9, ...double(31), 17, ...double(122), 25, ...double(4),
    34, 72, ...[4, 0, 0, 0, 1, 0, 0, 0, 3].flatMap(double), 40, 2,
    58, 3, 65, 66, 67, 81, ...double(.75), 90, 18, 9, ...double(3), 17, ...double(4),
  ]);
  const point = readGpsPoint(req, decodeGpsMessage(wire, req), 1);
  assert.deepEqual(point, { lat: 31, lon: 122, alt: 4, accuracy: 2, heading: .75, speed: 5, t: 1 });
  assert.equal(readGpsPoint(req, decodeGpsMessage(wire.subarray(0, 9), req), 1), undefined);
  assert.throws(() => decodeGpsMessage(wire.subarray(0, 11), req));
});

test("custom protobuf supports explicitly selected nested numeric field numbers", () => {
  const ch = { ...proto, schemaName: "example.LocationFix" };
  const req = gpsRequest(ch, { channel: ch.id, fields: { lat: "3.1", lon: "3.2", quality: "4" } }, 0, 1);
  const wire = Uint8Array.from([26, 18, 9, ...double(-1), 17, ...double(90), 32, 2]);
  assert.deepEqual(readGpsPoint(req, decodeGpsMessage(wire, req), 1), { lat: -1, lon: 90, t: 1, quality: 2 });
});

test("malformed records and no-fix periods interrupt segments without hiding valid samples or rounding CSV stamps", async () => {
  const json = '{"messages":[{"t":1700000000000000001,"size":3,"base64":"' + asBase64(example) + '"},' +
    '{"t":1700000001000000001,"size":2,"base64":"@!"},' +
    '{"t":1700000002000000001,"size":2,"base64":"' + asBase64({ position: { Lat: 22 } }) + '"},' +
    '{"t":1700000003000000001,"size":3,"base64":"' + asBase64(example) + '"}]}';
  const page = await gpsPage(request, async () => json);
  const track = gpsTrack(page.points, page.invalidTimes);
  assert.equal(track.points.length, 2);
  assert.equal(track.invalid, 2);
  assert.equal(track.points[0].stampNs, "1700000000000000001");
  assert.equal(track.points[0].invalidAfter, 1700000001000000000);
  assert.equal(track.points[1].breakBefore, true);
  assert.equal(gpsAt(track.points, 100), undefined);
  assert.equal(gpsAt(track.points, 1700000002000000000), track.points[0]);
  assert.equal(gpsAt(track.points, 1700000003000000000), track.points[1]);
  assert.equal(page.points[1].breakBefore, undefined);
  assert.equal(gpsTrack([], [1]).error, "invalid");
  assert.equal(gpsTrack([], []).error, undefined);
});

test("custom ROS2 schema uses numeric paths and aligns sparse columns by record time", async () => {
  const ch = { ...json, encoding: "cdr", schemaName: "custom/msg/Route" };
  const req = gpsRequest(ch, { channel: ch.id, fields: { speed: "" } }, 0, 5);
  const result = await gpsPage(req, async (method, [id, , , path]) => {
    assert.equal(id, ch.id);
    assert.equal(method, "numeric_series");
    assert.notEqual(path, "speed");
    if (path === "__size") return JSON.stringify({ times: [0, 1, 2, 3] });
    if (path === "position.Lat") return JSON.stringify({ times: [0, 2, 3], values: [12, 22, 32] });
    if (path === "position.LNG") return JSON.stringify({ times: [0, 1, 2, 3], values: [30, 40, null, 60] });
    return JSON.stringify({ times: [3], values: [7] });
  });
  assert.deepEqual(result.points, [{ lat: 12, lon: 30, t: 0 }, { lat: 32, lon: 60, t: 3, heading: 7, alt: 7, quality: 7 }]);
  assert.deepEqual(result.invalidTimes, [1, 2]);
});

test("read window follows minute buckets unless overview was explicitly requested", () => {
  assert.deepEqual(gpsRange(0, 1e12, 1), [0, gpsWindowNs]);
  assert.deepEqual(gpsRange(0, 1e12, 3e11), [18e10, 48e10]);
  assert.deepEqual(gpsRange(0, 1e12, 1e12), [7e11, 1e12]);
  assert.deepEqual(gpsRange(0, 1e12, 1, true), [0, 1e12]);
});

test("paged epoch reads prioritize playhead, retain equal timestamps and partition dense pages without dropping endpoints", async () => {
  const first = 1700000000000000000, middle = first + 60e9, last = first + 120e9;
  const values = [first, first + 1e9, first + 2e9, first + 3e9, middle - 1024, middle, middle, middle + 1024, last];
  let preview;
  const seen = [];
  const track = await readGpsRange({ ...request, first, last, limit: 3 }, async req => {
    seen.push(req.first);
    const ts = values.filter(t => t >= req.first && t <= req.last);
    return ts.length > req.limit ? { overflow: true } : { points: ts.map(t => ({ t, lat: 0, lon: 1 })), invalidTimes: [] };
  }, () => true, middle + 1e9, t => preview = t);
  assert.ok(seen[0] > first + 59e9);
  assert.ok(preview.loading);
  assert.deepEqual(preview.points.map(p => p.t), [middle, middle, middle + 1024, last]);
  assert.deepEqual(track.points.map(p => p.t), values);
  assert.equal(track.loading, false);
});

test("active panels share one worker read, release listeners and ignore results from a superseded seek", async () => {
  const ds = { kind: "xvp" };
  const reads = [];
  const worker = {
    rpc: async (op, payload) => {
      if (op === "prep_series") return { missing: [] };
      assert.equal(op, "gps_page");
      return new Promise(resolve => reads.push({ req: payload.request, resolve }));
    }
  };
  const a = [], b = [], c = [];
  const releaseA = subscribeGps(ds, worker, request, 10, t => a.push(t));
  const releaseB = subscribeGps(ds, worker, request, 10, t => b.push(t));
  await flush();
  assert.equal(reads.length, 1);
  releaseA();
  releaseB();
  const releaseC = subscribeGps(ds, worker, { ...request, first: 500, last: 800 }, 700, t => c.push(t));
  reads[0].resolve({ points: [{ lat: 10, lon: 12, t: 10 }], invalidTimes: [] });
  await flush();
  reads[1].resolve({ points: [{ lat: 33, lon: 10, t: 700 }], invalidTimes: [] });
  await flush();
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);
  assert.equal(c.at(-1).points[0].lat, 33);
  releaseC();
});

test("worker fallback and extension objects decode, failures and missing mappings do not synthesize positions", async () => {
  const load = async (source, req, worker) => {
    let dispose;
    const track = await new Promise(resolve => {
      dispose = subscribeGps(source, worker, req, 0, track => { if (!track.loading) resolve(track); });
    });
    dispose();
    return track;
  };
  const worker = { rpc: async () => { throw Error("offline") } };
  const ds = { kind: "xvp", query_messages: () => JSON.stringify({ messages: [{ t: 0, base64: asBase64(example) }] }) };
  const viaFallback = await load(ds, request, worker);
  assert.equal(viaFallback.points[0].speed, 4);
  const ext = { kind: "ext", query_messages: () => JSON.stringify({ messages: [{ t: 0, value: example }] }) };
  assert.equal((await load(ext, request)).points[0].lon, -73.01);
  assert.equal((await load({ kind: "xvp" }, request)).error, "read");
  assert.equal((await load(ds, { ...request, fields: {} })).error, "fields");
});

test("indexed MCAP handoff trims overlap and recomputes invalid boundaries without retaining a package", () => {
  const point = t => ({ t, lat: 1, lon: 10 });
  const prev = gpsTrack([point(1), point(3), point(4)], [2]);
  const next = gpsTrack([point(3), point(5)], [4]);
  const merged = joinGpsTrack(prev, next);
  assert.deepEqual(merged.points.map(p => p.t), [1, 3, 5]);
  assert.deepEqual(merged.invalidTimes, [2, 4]);
  assert.equal(merged.points[1].invalidAfter, 4);
  assert.equal(merged.points[2].breakBefore, true);
});

test("live history reuses decoded values, refreshes on freeze, and releases the observer after the last panel closes", () => {
  const ring = [{ tNs: 1, bytes: asBytes(example), value: null }];
  let handler, disposed = 0;
  const ds = {
    kind: "live", history: () => ring, end_time_ns: () => 10, observe: (_, fn) => {
      handler = fn;
      return () => disposed++;
    }
  };
  const received = [];
  const stop = subscribeGps(ds, null, request, 1, t => received.push(t));
  const stop2 = subscribeGps(ds, null, request, 1, () => { });
  assert.equal(received[0].points.length, 1);
  ring.push({ tNs: 2, value: example });
  handler(null);
  assert.equal(received[1].points.length, 2);
  stop2();
  assert.equal(disposed, 0);
  handler(ring[1]);
  stop();
  assert.equal(disposed, 1);
});

test("minute shifts reuse four cached GPS pages and sparse channel queries share a single cursor", async () => {
  let calls = 0, pending = 0, peak = 0;
  const ds = {
    kind: "xvp", query_messages: () => { throw Error("use queryReady"); },
    queryReady: async (method, [id]) => {
      assert.equal(method, "query_messages");
      assert.ok(id === 2 || id === 4);
      calls++;
      peak = Math.max(peak, ++pending);
      await flush();
      pending--;
      return JSON.stringify({ messages: [] });
    },
  };
  const read = async (first, channel) => {
    const req = { ...request, channel, first, last: first + gpsWindowNs };
    let stop;
    const track = await new Promise(resolve => {
      stop = subscribeGps(ds, null, req, first, t => { if (!t.loading) resolve(t); });
    });
    stop();
    assert.equal(track.error, undefined);
  };
  await Promise.all([read(0, json), read(0, manual)]);
  assert.equal(calls, 10);
  assert.equal(peak, 1);
  await read(60e9, json);
  assert.equal(calls, 11);
});

test("manually selected GCJ-02 coordinates are converted before tracking", () => {
  const req = gpsRequest(json, { channel: 2, crs: "gcj02" }, 0, 1);
  const point = readGpsPoint(req, { position: { Lat: 39.9102265, LNG: 116.4037136 } }, 1);
  assert.ok(Math.abs(point.lat - 39.908823) < 0.00005);
  assert.ok(Math.abs(point.lon - 116.39747) < 0.00005);
});

test("keyboard steps use the displayed fix even between sample times",()=>{
  const fixes=[10,20,30].map(t=>({t,lat:0,lon:0}));
  assert.equal(gpsIndex(fixes,5),-1);
  assert.equal(gpsIndex(fixes,20),1);
  assert.equal(fixes[gpsIndex(fixes,26)-1].t,10);
  assert.equal(fixes[gpsIndex(fixes,26)+1].t,30);
});

test("sparse duplicate-time columns never pair unrelated latitudes and longitudes",async()=>{
  const req=gpsRequest({...json,encoding:"cdr",schemaName:"custom/msg/Route"},{channel:2},0,4);
  const page=await gpsPage(req, async (_,args)=>{
    const path=args[3];
    if(path==="__size") return JSON.stringify({times:[1,1,2,2]});
    if(path==="position.Lat") return JSON.stringify({times:[1,2,2],values:[1,3,4]});
    if(path==="position.LNG") return JSON.stringify({times:[1,1,2,2],values:[10,20,30,40]});
    return JSON.stringify({times:[],values:[]});
  });
  assert.deepEqual(page.invalidTimes,[1,1]);
  assert.deepEqual(page.points.map(p=>[p.lat,p.lon]),[[3,30],[4,40]]);
});
