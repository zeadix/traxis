// Run on each revision with Node 22.18+. This measures CPU preparation only.
// Keep the sensor transformation moving to defeat whole-layer caching.
import { createHash } from "node:crypto";
import { parseSceneUpdate } from "../src/scene/parse.ts";

const cubes = Array.from({length:20000}, (_, i) => ({
  pose: {
    position: {x:i % 200, y:Math.floor(i / 200), z:0},
    orientation: {x:0,y:0,z:0,w:1},
  },
  size: {x:1,y:1,z:0.05},
  color: {r:(i % 100)/100,g:0.4,b:0.6,a:0.9},
}));
const data = {entities:[{id:"cells",frame_id:"grid",cubes}]};
const times = [];
let mesh;
for (let i=-20; i<100; ++i) {
  const transform = {m:Float32Array.of(0,-1,0,1,0,0,0,0,1),t:[i,0,0]};
  const start = performance.now();
  const scene = parseSceneUpdate(data, () => transform);
  const ms = performance.now() - start;
  mesh = scene.meshes.cube.transparent;
  if (mesh.count !== cubes.length || scene.center[0] !== i-49.5) throw Error("Incomplete instance set");
  if (i >= 0) times.push(ms);
}
times.sort((a,b) => a-b);
console.log(JSON.stringify({
  node:process.version, samples:times.length, instances:cubes.length,
  p50Ms:times[49], p95Ms:times[94],
  sha256:createHash("sha256").update(mesh.vertexData).digest("hex"),
}));
