import assert from "node:assert/strict";
import {test} from "node:test";
import {combinePoints, joinVertices, mapCloud} from "./cloudGeometry.ts";
import {CHUNK_POINTS, pointsBounds} from "./pointcloud.ts";
import {createPointSelector, POINT_STRIP} from "./pointSelection.ts";
import {cropCloud, pickPoint} from "./cloudTools.ts";

test("100k framed ROS points retain exact XYZ, packed RGBA and chunk bounds after TF", () => {
  const count = 100_000;
  // ROS packets start with a uint32 count and end with the frame name.
  const buffer = new ArrayBuffer(4 + count * 28 + 5);
  const points = new Float32Array(buffer, 4, count * 7);
  for (let i = 0; i < points.length; i += 7) {
    points[i] = i % 147 - 53.1;
    points[i+1] = i / 2356.8;
    points[i+2] = (i % 1024) * -.2;
    points[i+3] = .37;
    points[i+4] = i % 256 / 255;
    points[i+5] = -0;
    points[i+6] = 1;
  }
  new Uint32Array(buffer, 4, points.length)[3] = 0x7f801234;
  const original = points.slice();
  const m = Float32Array.of(.6,-.8,0,.8,.6,0,0,0,1);
  const t = [1.234567890123, -3.141592653589793, 420.1];
  const reference = points.slice();
  for (let i = 0; i < points.length; i += 7) {
    for (let axis = 0; axis < 3; axis++) {
      reference[i+axis] = m[3*axis]*points[i] + m[3*axis+1]*points[i+1] + m[3*axis+2]*points[i+2] + t[axis];
    }
  }
  const mapped = mapCloud(points, {m,t});
  const first = combinePoints([mapped]);
  assert.equal(first.vertexCount, count);
  assert.deepEqual(new Uint32Array(first.vertexData.buffer), new Uint32Array(reference.buffer));
  assert.deepEqual(first.chunks, [
    {start:0, count:CHUNK_POINTS, ...pointsBounds(reference.subarray(0,CHUNK_POINTS*7))},
    {start:CHUNK_POINTS, count:count-CHUNK_POINTS, ...pointsBounds(reference.subarray(CHUNK_POINTS*7))},
  ]);
  const redraw = combinePoints([mapped]);
  assert.equal(redraw.vertexData, first.vertexData);
  assert.equal(redraw.chunks, first.chunks);
  const moved = mapCloud(points, {m,t:[t[0]+100,t[1],t[2]]});
  assert.notEqual(moved.vertexData, first.vertexData);
  assert.notEqual(moved.chunks[0].min[0], first.chunks[0].min[0]);
  assert.deepEqual(new Uint32Array(buffer, 4, points.length), new Uint32Array(original.buffer));
});

test("merged and cropped scans preserve culling, sampling and original pick IDs", () => {
  const hidden = mapCloud(Float32Array.of(4,0,0,1,0,0,1));
  const xyz = Float32Array.of(0,0,.25,1,1,1,1, 0,0,-.25,1,0,0,1);
  const visible = mapCloud(xyz);
  assert.equal(visible.vertexData, xyz);
  const scene = combinePoints([hidden, visible]);
  assert.deepEqual(scene.chunks.map(c => [c.start,c.count]), [[0,1],[1,2]]);
  assert.equal(visible.chunks[0].start, 0);
  assert.deepEqual(joinVertices([hidden.vertexData,xyz]),scene.vertexData);
  const mvp = Float32Array.of(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1);
  const select = createPointSelector();
  const all = select(scene, mvp);
  assert.deepEqual([...all.stats.indices], [1,2]);
  const sample = select({...scene,budget:1}, mvp);
  assert.deepEqual([...sample.stats.indices], [2]);
  const pick = pickPoint(scene.vertexData,mvp,100,100,50,50,2,sample.stats.indices);
  assert.equal(pick?.index, 2);
  assert.deepEqual(pick?.rgb, [1,0,0]);
  const cropped = combinePoints([{vertexData:cropCloud(xyz,0,1,0)}]);
  assert.equal(cropped.vertexCount, 1);
  assert.equal(cropped.chunks[0].min[2], .25);
  assert.deepEqual(combinePoints([]), {vertexData:new Float32Array(),vertexCount:0,chunks:[]});
  assert.deepEqual(mapCloud(new Float32Array()).chunks, []);
});

test("WebGPU point strip keeps the exact diagonal, winding and corner coordinates", () => {
  const a = [-1,-1], b = [1,-1], c = [1,1], d = [-1,1];
  const [v0,v1,v2,v3] = POINT_STRIP;
  // Rotate the first triangle to start at A. Winding reverses on odd strip triangles.
  assert.deepEqual([[v2,v0,v1],[v2,v1,v3]], [[a,b,c],[a,c,d]]);
  assert.equal(POINT_STRIP.length, 4);
});
