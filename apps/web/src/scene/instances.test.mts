import assert from "node:assert/strict";
import { test } from "node:test";
import { CubeLinks, INSTANCE_STRIDE, mergeScenes, parseSceneUpdate } from "./parse.ts";
import { resolveSceneStyle } from "./appearance.ts";
import { pointsBounds } from "./pointcloud.ts";

test("packed instances preserve opacity buckets, IDs and rotated box bounds across growth", () => {
  const count = 1031;
  const entities = Array.from({length:count}, (_, i) => ({
    id:String(i), frame_id:"sensor",
    cubes:[{
      size:{x:3, y:5, z:2},
      pose:{position:{x:i%8,y:i%13,z:i%3},orientation:{x:0,y:Math.sin(i),z:0,w:Math.cos(i)}},
      color:{r:1,g:0,b:1,a:i%3 ? 1 : 0.5},
    }],
  }));
  const scene = parseSceneUpdate({entities}, () => ({
    m:Float32Array.of(0,-1,0, 1,0,0, 0,0,1), t:[-2,17,0],
  }));
  assert.equal(scene.stats.cubes, count);
  const min = [Infinity,Infinity,Infinity], max = [-Infinity,-Infinity,-Infinity];
  for (const [set, alpha] of [[scene.meshes.cube.opaque,1],[scene.meshes.cube.transparent,0.5]] as const) {
    const v = set.vertexData;
    assert.equal(v.length, set.count * INSTANCE_STRIDE);
    assert.deepEqual(set.entityIds, entities.filter(e => e.cubes[0].color.a === alpha).map(e => e.id));
    for (let at=0; at<v.length; at+=INSTANCE_STRIDE) {
      assert.equal(v[at+18], alpha);
      for (let axis=0; axis<3; axis++) {
        for (let corner=0; corner<8; corner++) {
          let pos = v[at+9+axis];
          for (let i=0; i<3; i++)
            pos += v[at+3*axis+i]*v[at+12+i]*(corner & (1<<i) ? 0.5 : -0.5);
          min[axis] = Math.min(min[axis],pos);
          max[axis] = Math.max(max[axis],pos);
        }
      }
    }
  }
  assert.deepEqual(scene.center, min.map((lo,i) => (lo+max[i])/2));
  assert.ok(Math.abs(scene.radius - Math.hypot(...min.map((lo,i) => max[i]-lo))/2) < 1e-8);
});

test("occupancy cells share one TF lookup while retaining per-cell diagnostics and exact paint", () => {
  const color = {r:.47,g:.56,b:.67,a:.9};
  const cubes = Array.from({length:80}, (_,i)=>({color:{...color,a:i===42 ? 1 : .9}}));
  const entities = [{id:"grid",frame_id:"map",cubes}];
  const profile = resolveSceneStyle({}, "light");
  let calls = 0;
  const input = parseSceneUpdate({entities}, ()=>{ calls++; return null; }, undefined, undefined, profile.forTopic("/map"));
  assert.equal(calls,1);
  assert.deepEqual(input.unresolvedFrames,[["map",80]]);
  const fresh = parseSceneUpdate({entities}, ()=>null, undefined, undefined, {
    topic:"/map",
    paint(role, source, entity) { return profile.forTopic("/map").paint(role,source,entity); },
  });
  assert.deepEqual(input, fresh);
  const paint = profile.forTopic("/map");
  const original = paint.paint("box",color);
  color.r = 1;
  assert.deepEqual(paint.paint("box",{...color,r:.47}), original);
  assert.deepEqual(paint.paint("box",color), profile.forTopic("/map").paint("box",color));
});

test("immutable single batches are shared and multi-channel cube links retain arbitrary gaps", () => {
  const layer = parseSceneUpdate({entities:[{id:"grid", cubes:[{},{}]}]});
  const empty = parseSceneUpdate({});
  const gap = parseSceneUpdate({entities:[{cubes:[{}]}]});
  delete gap.meshes.cube.opaque.entityIds;
  const one = mergeScenes([empty,layer,empty])!;
  assert.equal(one.meshes.cube.opaque, layer.meshes.cube.opaque);
  const all = mergeScenes([layer,empty,gap,layer])!;
  assert.deepEqual(all.meshes.cube.opaque.entityIds, ["grid","grid",undefined,"grid","grid"]);
  const links = new CubeLinks();
  [layer,empty,gap,layer].forEach((s,i)=>links.append(i,s.meshes.cube.opaque));
  assert.deepEqual(links.get(1), {channel:0,id:"grid"});
  assert.equal(links.get(2), undefined);
  assert.deepEqual(links.get(4), {channel:3,id:"grid"});
  assert.equal(links.indexOf({channel:3,id:"grid"}),3);
  assert.equal(links.indexOf({channel:2,id:"grid"}),-1);
  assert.equal(links.get(5), undefined);
  assert.equal(new CubeLinks().get(0), undefined);
});

test("packed point bounds ignore RGBA and isolate invalid coordinates per axis", () => {
  const data = Float32Array.of(1,2,3,999,999,999,999, NaN,-9,5,-333,0,0,1, -2,8,NaN,0,1,0,1);
  assert.deepEqual(pointsBounds(data), {min:[-2,-9,3],max:[1,8,5]});
  assert.deepEqual(pointsBounds(data.subarray(0,7)),{min:[1,2,3],max:[1,2,3]});
  assert.deepEqual(pointsBounds(data.subarray(0,0)),{
    min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity],
  });
});
