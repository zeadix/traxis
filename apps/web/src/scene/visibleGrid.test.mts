import assert from "node:assert/strict";
import {test} from "node:test";
import {createVisibleGrid} from "./renderBatches.ts";
import {createSceneGrid} from "./environment.ts";
import {resolveSceneStyle} from "./appearance.ts";

const orthographic = Float32Array.of(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1);
const axis = [0,0,0, 1,0,0,1, 0,0,3, 1,0,0,1];
function line(x: number, y: number, x1: number, y1: number, a = 1) {
  return [x,y,0, .1,.2,.5,a, x1,y1,0, .5,.7,.8,a];
}
function grid(...lines: number[][]) {
  return {
    vertexData: new Float32Array([...lines.flat(), ...axis]),
    widths: Float32Array.from(lines, (_,i) => .5 + i * .05),
    axisStart: lines.length * 2,
  };
}

test("grid culling retains a crossing with both ends offscreen, antialias fringes and the world axes", () => {
  const crossing = line(-3,0,4,0);
  const edge = line(1.01,-.2,1.01,.8);
  const source = grid(line(2,-1,2,1), crossing, line(0,0,.2,.2,0), edge, line(-3,-4,3,-2));
  const select = createVisibleGrid();
  const visible = select(source, orthographic, 100, 80);
  assert.deepEqual(visible.vertexData, grid(crossing,edge).vertexData);
  assert.deepEqual([...visible.widths], [source.widths[1], source.widths[3]]);
  assert.equal(visible.axisStart, 4);
  assert.equal(select(source, orthographic.slice(), 100, 80), visible);
  assert.deepEqual(select(source, orthographic, 1000, 80).vertexData, grid(crossing).vertexData);
  assert.deepEqual(select(grid(), orthographic, 100, 80), grid());
});

test("near plane crossings keep unmodified colors, even when the original endpoints are outside opposite clip planes", () => {
  // w = y, clip y = 0
  const matrix = orthographic.slice();
  matrix[5] = matrix[15] = 0;
  matrix[7] = 1;
  const crossing = line(0,-2,0,2);
  const source = grid(crossing,line(.1,-2,.1,-.2));
  const select = createVisibleGrid();
  assert.deepEqual(select(source,matrix,640,480), grid(crossing));
  matrix[12] = -20;
  assert.deepEqual(select(source,matrix,640,480), grid());
});

test("ground cache invalidates on a theme change, movement or resize without modifying the source", () => {
  const sceneGrid = createSceneGrid();
  const camera = {dist: 14,target:[0,0,0]};
  const a = sceneGrid(camera,resolveSceneStyle({}, "light").environment);
  const b = sceneGrid(camera,resolveSceneStyle({}, "dark").environment);
  const original = a.vertexData.slice();
  const select = createVisibleGrid();
  const subset = select(a, orthographic, 500, 400);
  assert.ok(subset.axisStart > 0 && subset.axisStart < a.axisStart / 2);
  const updated = select(b,orthographic,500,400);
  assert.notDeepEqual(subset.vertexData,updated.vertexData);
  assert.equal(select(b,orthographic.slice(),500,400), updated);
  const shifted = orthographic.slice();
  shifted[12] = -6;
  assert.notDeepEqual(select(b,shifted,500,400).vertexData,updated.vertexData);
  assert.deepEqual(a.vertexData,original);
});
