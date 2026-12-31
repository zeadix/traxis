import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveSceneStyle } from "./appearance.ts";
import { appendEnvTriangles, createSceneGrid, gridLod, directionalLight } from "./environment.ts";
import { createBackdropMesh, sceneBackdrop } from "./backdrop.ts";
import { createLineWidths, createTriangleBatches } from "./renderBatches.ts";

const day = resolveSceneStyle({}, "light").environment;
const night = resolveSceneStyle({}, "dark").environment;
const triangles = (...flags: number[]) => ({
  vertexCount: flags.length * 3,
  vertexData: Float32Array.from({length: flags.length * 21}, (_, i) => Math.floor(i / 21) + 1),
  transparent: Uint8Array.from(flags.flatMap(flag => [flag, flag, flag])),
  transparentCount: flags.reduce((sum, flag) => sum + flag * 3, 0),
});

test("contact shadows follow the vehicle independently of the grid and keep vertex flags aligned", () => {
  const scene = {radius: 1, triangles: triangles(1, 0), carShadow: true, appearance: day};
  const hidden = {...scene, showGrid: false, carShadow: false};
  assert.equal(appendEnvTriangles(hidden), hidden);
  const noShadow = appendEnvTriangles({...scene, appearance: {...day, shadow: 0}});
  const normal = appendEnvTriangles(scene);
  const strong = appendEnvTriangles({...scene, appearance: {...day, shadow: 1}});
  assert.equal(noShadow.triangles, scene.triangles);
  assert.equal(normal.triangles.vertexCount, scene.triangles.vertexCount + normal.shadowTriangleVertices);
  assert.equal(strong.shadowTriangleVertices, normal.shadowTriangleVertices);
  assert.deepEqual(appendEnvTriangles({...scene,showGrid:false}).triangles,normal.triangles);
  const copy = appendEnvTriangles(scene);
  copy.triangles.vertexData.fill(0);
  assert.deepEqual(appendEnvTriangles(scene).triangles,normal.triangles);
  const alpha = (s) => s.triangles.vertexData[s.shadowTriangleVertices * 7 - 1];
  assert.ok(alpha(strong) > alpha(normal) && alpha(normal) > 0);
  assert.equal(normal.triangles.transparent.length, normal.triangles.vertexCount);
  assert.deepEqual(normal.triangles.transparent.slice(normal.shadowTriangleVertices), scene.triangles.transparent);
  assert.deepEqual(normal.triangles.vertexData.slice(normal.shadowTriangleVertices * 7), scene.triangles.vertexData);
  assert.equal(directionalLight(undefined), directionalLight(day));
  assert.equal(directionalLight({...night, light: 0}), 0);
});

test("screen backdrop follows pitch and theme, cached across time, translation and yaw", () => {
  const mesh = createBackdropMesh();
  const camera = {dist:10, yaw:0, pitch:.21, mode2D:false};
  const first = mesh(day,camera);
  assert.ok(first.length && first.every(Number.isFinite));
  assert.equal(mesh(day,{...camera,dist:80,yaw:.38,target:[235,19,0]}),first);
  assert.notDeepEqual(mesh(day,{...camera,pitch:.4}),first);
  assert.notDeepEqual(mesh(night,camera),first);
  assert.equal(mesh({...day,backdrop:"flat"},camera),undefined);
  assert.equal(mesh({...day,gradientStrength:0},camera),undefined);
  assert.equal(mesh(undefined,camera),undefined);
  const soft = {...day,backdrop:"soft"};
  assert.equal(mesh(soft,camera),mesh(soft,{...camera,pitch:.5,mode2D:true}));
  for (const env of [day,night]) {
    const sky = sceneBackdrop(env,camera);
    assert.ok(Math.abs(sky.glow.y - .32) < .01);
    assert.ok(sceneBackdrop(env,{...camera,mode2D:true}).glow.y < 0);
    for (const pitch of [-Math.PI/2, 0, Math.PI/2]) {
      assert.ok(mesh(env,{...camera,pitch}).every(Number.isFinite));
    }
  }
});

test("grid reuses uploads until translation, LOD or color changes", () => {
  const grid = createSceneGrid();
  const camera = {dist: 10, target: [8, -3, 0], yaw: 0, pitch: 0, mode2D: false};
  const first = grid(camera, day);
  assert.equal(grid({...camera, target:[8.1,-3.05,0]}, day), first);
  assert.equal(grid({...camera, yaw: .1, dist: 13}, {...day}), first);
  assert.notEqual(grid({...camera, dist: 140}, day), first);
  const blue = grid(camera, {...night, grid: "#0000ff", axisX: "#ff0000"});
  assert.deepEqual([...blue.vertexData.slice(3, 6)], [0,0,1]);
  assert.deepEqual([...blue.vertexData.slice(blue.axisStart * 7 + 3, blue.axisStart * 7 + 6)], [1,0,0]);
  assert.notEqual(blue, grid({...camera, target: [8, -2, 0]}, night));
});

test("grid fades out over a wide footprint with bounded subpixel line batches", () => {
  const grid = createSceneGrid();
  for (const dist of [2, 6, 14, 30, 60, 90, 140, 165, 2500]) {
    const {half, minorHalf} = gridLod(dist);
    assert.ok(half >= 5 * dist && minorHalf >= 1.5 * dist);
    const {vertexData, widths, axisStart} = grid({dist, target:[0,0,0]}, day);
    assert.equal(widths.length, axisStart / 2);
    assert.ok(widths.length < 3000);
    assert.equal(new Set(widths).size, 2);
    assert.ok(widths.every(w => w > 0 && w < 1));
    const peaks = new Map<number,number>();
    for (let i = 0; i < axisStart; i++) {
      const width = widths[Math.floor(i/2)];
      const radius = width > .7 ? half : minorHalf;
      const d = Math.hypot(vertexData[i*7], vertexData[i*7+1]);
      const alpha = vertexData[i*7+6];
      if (d >= radius) assert.equal(alpha, 0);
      peaks.set(width, Math.max(peaks.get(width) ?? 0, alpha));
    }
    const [fine, coarse] = peaks.values();
    assert.ok(fine > 0 && fine < coarse && coarse < .65);
  }
});

test("ground grid lines end at intersections at all scales while following a moving target", () => {
  const grid = createSceneGrid();
  for (const [dist, minor, major] of [[2, .25, 1], [6, .5, 2.5], [14, 1, 5], [90, 5, 25], [165, 25, 100]]) {
    const {vertexData: v, widths, axisStart} = grid({dist, target:[235.1, -19.47, .7]}, day);
    const lines = [];
    for (let i = 0; i < axisStart * 7; i += 14) {
      const step = widths[i/14] > .7 ? major : minor;
      for (const j of [i, i+7]) {
        assert.ok(Number.isInteger(v[j]/step) && Number.isInteger(v[j+1]/step));
        assert.equal(v[j+2], 0);
      }
      lines.push([v[i],v[i+1],v[i+7],v[i+8]]);
    }
    assert.ok(lines.some(([x,y,x1]) => x===x1 && x%major!==0 && y%minor===0));
    for (const [x,y,x1,y1] of lines) {
      for (const [px,py] of [[x,y],[x1,y1]]) {
        assert.ok(lines.some(([a,b,c,d]) => (a===c)!==(x===x1) && px>=a && px<=c && py>=b && py<=d));
      }
    }
  }
});

test("triangle partition preserves order and skips copies for already ordered or empty streams", () => {
  const split = createTriangleBatches();
  for (const sorted of [triangles(), triangles(0,0), triangles(1), triangles(0,1)]) {
    assert.equal(split(sorted).data, sorted.vertexData);
  }
  const source = triangles(1,0,0,1,0);
  const result = split(source);
  assert.equal(result.opaqueEnd, 9);
  assert.deepEqual([...result.data.filter((_, i) => i % 21 === 0)], [2,3,5,1,4]);
  assert.equal(split(source), result);
  assert.equal(source.vertexData[0], 1);
});

test("optional line widths leave the default path allocation-free and pad overlays", () => {
  const prepare = createLineWidths();
  assert.equal(prepare({vertexCount: 0}), undefined);
  const widths = new Float32Array([2,4]);
  assert.equal(prepare({widths, vertexCount: 4}), widths);
  const extended = prepare({widths, vertexCount: 6});
  assert.deepEqual([...extended], [2,4,1]);
  assert.equal(prepare({widths, vertexCount: 6}), extended);
  assert.deepEqual([...prepare({widths, vertexCount: 2})], [2]);
  assert.equal(prepare({vertexCount: 8}), undefined);
});
