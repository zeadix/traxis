import assert from "node:assert/strict";
import {test} from "node:test";
import {createGlStreams} from "./glStreams.ts";
import {createPointSelector} from "./pointSelection.ts";
import {pointBudget, readSceneStyle, parseSceneStyle, resolveSceneStyle} from "./appearance.ts";

const view = (shift = 0) => new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, shift,0,0,1]);
function points() {
  return {
    vertexData: Float32Array.from({length: 56}, (_, i) => i),
    sizes: Float32Array.from({length: 8}, (_, i) => 1 + i),
    vertexCount: 8,
    chunks: [0,4].map(start => ({
      start, count: 4, min:[start,0,0], max:[start+.5,.5,.5],
    })),
  };
}

test("point packets and pick indices follow exact visible ranges, including equal-size changes", () => {
  const select = createPointSelector(), source = points();
  const left = select(source, view());
  assert.deepEqual([...left.stats.indices], [0,1,2,3]);
  assert.equal(select({...source}, view(.01)), left);
  const right = select(source, view(-4));
  assert.notEqual(right, left);
  assert.deepEqual([...right.stats.indices], [4,5,6,7]);
  assert.deepEqual([...right.sizes], [5,6,7,8]);
  assert.deepEqual(right.data, source.vertexData.slice(28));
  assert.equal(select(source, view(-4.1)), right);
  const empty = select(source, view(42));
  assert.equal(empty.stats.drawn, 0);
  assert.equal(empty.data.length, 0);
  assert.deepEqual([...select(source, view()).stats.indices], [0,1,2,3]);
});

test("decimation invalidates on replacement, new sizes, limit and retirement", () => {
  const select = createPointSelector();
  const source = {...points(), chunks: [], budget: 2};
  const small = select(source, view());
  assert.deepEqual([...small.stats.indices], [2,6]);
  assert.deepEqual([...small.sizes], [3,7]);
  const missing = select({...source,sizes:undefined},view());
  assert.equal(missing.sizes, undefined);
  const changed = select({...source, sizes:source.sizes.map(v=>v+1)},view());
  assert.deepEqual([...changed.sizes], [4,8]);
  const latest = {...source, vertexData:source.vertexData.map(v=>v+10)};
  const fresh = select(latest, view());
  assert.equal(fresh.data[0], 24);
  assert.equal(select(latest, view(.1)), fresh);
  select.clear();
  assert.notEqual(select(latest, view()).data.buffer, fresh.data.buffer);
  const full = select({...latest,budget:8}, view());
  assert.equal(full.data, latest.vertexData);
  assert.equal(full.sizes, latest.sizes);
  assert.equal(full.stats.indices, undefined);
  assert.equal(select({...latest,budget:0},view()).stats.drawn, 0);
});

test("WebGL uploads only changed typed views per stream and deletes every VBO", () => {
  const uploads = [], releases = [];
  let bound;
  const driver = {
    createBuffer: () => ({}),
    bindBuffer: (_, b) => { bound = b; },
    bufferData: (_, data, __, first, length) => uploads.push([bound,data,first,length]),
    deleteBuffer: b => releases.push(b),
  };
  const {create,upload,empty,destroy} = createGlStreams(driver);
  const a = create(), b = create(), source = points().vertexData;
  upload(a, source, 0, 28);
  upload(b, source, 0, 28);
  upload(a, source, 0, 28);
  assert.equal(bound,a);
  assert.equal(uploads.length,2);
  upload(a,source,28,28);
  upload(a,source,28,14);
  upload(a,source.subarray(0),28,14);
  assert.equal(uploads.length,5);
  empty(a); empty(a);
  upload(a,source,0,0);
  assert.equal(uploads.length,6);
  upload(a, source, 0, 28);
  assert.equal(uploads.length,7);
  destroy(); destroy();
  assert.deepEqual(releases,[a,b]);
  assert.throws(() => createGlStreams({createBuffer:()=>null}).create(), /allocation/);
});

test("point quality presets are explicit display limits and do not override source colours", () => {
  assert.equal(pointBudget({}), 500000);
  for (const [cloudQuality, limit] of [["smooth",100000],["balanced",500000],["highQuality",1000000],["customLimit",123456]]) {
    const style = parseSceneStyle({mode:"original",cloudQuality,pointLimit:cloudQuality==="customLimit"?limit:undefined});
    assert.equal(pointBudget(readSceneStyle(JSON.parse(JSON.stringify(style)))),limit);
    const c = {r:.42,g:.3,b:.53,a:1};
    const painted = resolveSceneStyle(style,"dark").forTopic().paint("point",c);
    for(const key of Object.keys(c)) assert.equal(painted[key],c[key]);
  }
  assert.throws(()=>parseSceneStyle({cloudQuality:"extreme"}));
  assert.throws(()=>parseSceneStyle({pointLimit:100000}));
  for(const pointLimit of [9999,2000001,20000.5,NaN,"10000"]) {
    assert.throws(()=>parseSceneStyle({cloudQuality:"customLimit",pointLimit}));
  }
});

test("repeated large scans refine coarse bounds without losing source IDs, sizes or full-view fidelity", () => {
  const select = createPointSelector();
  const vertexData = new Float32Array(8192 * 7);
  for (let i = 0; i < 8192; i++) vertexData[i*7] = i < 4096 ? 0 : 4;
  const cloud = {vertexData, vertexCount:8192, sizes:Float32Array.from({length:8192},(_,i)=>i),
    chunks:[{start:0,count:8192,min:[0,0,0],max:[4,0,0]}]};
  assert.equal(select(cloud, view()).data, vertexData);
  const part = select(cloud, view(-4));
  assert.equal(part.stats.drawn, 4096);
  assert.equal(part.stats.indices[0], 4096);
  assert.equal(part.sizes.at(-1), 8191);
  assert.equal(select(cloud, view(-4.25)), part);
  assert.equal(select(cloud, view()).stats.indices.at(-1), 4095);
  const all = view(); all[0] = .2;
  assert.equal(select(cloud, all).data, vertexData);
  const replacement = {...cloud, vertexData:new Float32Array(vertexData.length)};
  select(replacement, view());
  assert.equal(select(replacement, view()).data, replacement.vertexData);
  select.clear();
  assert.equal(select(cloud, view()).data, vertexData);
});
