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

test("a 6,400-cell moving ROS grid keeps every solid, bounds, ID and colour without growing the instance array", () => {
  const width = 80;
  const cubes = Array.from({length:width*width}, (_,i) => ({
    size: {x:.5, y:.5, z:.05},
    color: i%width === 0 || i%width === width-1 || i < width || i >= width*(width-1)
      ? {r:.92,g:.3,b:.16,a:.9} : {r:.47,g:.56,b:.67,a:.9},
    pose: {
      position: {x:(i%width+.5)*.5-20, y:(Math.floor(i/width)+.5)*.5-20, z:0},
      orientation: {x:0,y:0,z:0,w:1},
    },
  }));
  const entity = {id:"occupancy",frame_id:"map",cubes};
  const style = resolveSceneStyle({}, "light").forTopic("/map");
  let paints = 0;
  const actualStyle = {...style,paint(...args: Parameters<typeof style.paint>) {
    paints++;
    return style.paint(...args);
  }};
  for (const angle of [.326,-.92]) {
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const transform = () => ({
      m: Float32Array.of(cos,-sin,0,sin,cos,0,0,0,1),
      t: [-19.580000000001,8.335,2.772] as [number,number,number],
    });
    paints = 0;
    const grouped = parseSceneUpdate({entities:[entity]},transform,undefined,undefined,actualStyle);
    // Split at each cell to exercise the ordinary, unbatched transform path.
    const separate = parseSceneUpdate({entities:cubes.map(cube=>({...entity,cubes:[cube]}))},transform,undefined,undefined,style);
    assert.deepEqual(grouped, separate);
    assert.equal(grouped.stats.cubes,6400);
    const packed=grouped.meshes.cube.transparent.vertexData;
    assert.equal(packed.buffer.byteLength, 6400*INSTANCE_STRIDE*4);
    assert.equal(paints,157);
  }
  const missing = parseSceneUpdate({entities:[entity]},()=>null);
  assert.deepEqual(missing.unresolvedFrames,[["map",6400]]);
  const hidden = parseSceneUpdate({entities:[entity]},()=>null,{cubes:false});
  assert.equal(hidden.stats.cubes,0);
  assert.deepEqual(hidden.unresolvedFrames,[]);
});

test("mixed roles, opacity and wireframes retain their individual box paths", () => {
  const cubes = Array.from({length:70}, (_,i)=>({
    sceneRole: i===23 ? "vehicle" as const : "box" as const,
    size:{x:3,y:2,z:1}, pose:{position:{x:i,y:0,z:-1},orientation:{x:0,y:0,z:0,w:1}},
    color:{r:.75,g:.75,b:.75,a:i===10 ? .3 : 1},
  }));
  const render = () => {
    const style = resolveSceneStyle({roles:{vehicle:{surface:"wire"},box:{surface:"outline"}}},"dark").forTopic("/vehicles");
    const entity = {id:"fleet",frame_id:"map",cubes};
    const grouped = parseSceneUpdate({entities:[entity]},()=>null,undefined,undefined,style);
    const separate = parseSceneUpdate({entities:cubes.map(cube=>({...entity,cubes:[cube]}))},()=>null,undefined,undefined,style);
    assert.deepEqual(grouped,separate);
    assert.equal(grouped.meshes.cube.opaque.count,68);
    assert.equal(grouped.meshes.cube.transparent.count,2);
  };
  render();
  cubes[64].pose.orientation = {x:0,y:.6,z:0,w:.8};
  render();
  cubes[12].size.z = 9;
  render();
});

test("linked selection follows IDs across shapes, channels, opacity changes and gaps", async () => {
  const {SceneLinks} = await import("./parse.ts");
  const shade = {r:1,g:0,b:1,a:.5};
  const mixed = parseSceneUpdate({entities:[
    {spheres:[{}]},
    {id:"object", spheres:[{}, {color:shade}], arrows:[{color:shade}]},
    {id:"joint", cylinders:[{}]},
  ]});
  const scene = new SceneLinks();
  scene.append(7,mixed.meshes);
  scene.append(9,mixed.meshes);
  const link = {channel:9,id:"object"};
  assert.equal(scene.get({type:"sphere",index:2}),undefined);
  assert.deepEqual(scene.get({type:"cylinder",index:1}),{channel:9,id:"joint"});
  assert.deepEqual(scene.get({type:"cylinder",index:1,transparent:true}),link);
  const picked = {type:"cone" as const,index:1,transparent:true};
  assert.deepEqual(scene.get(picked),link);
  assert.equal(scene.find(link,picked),picked);
  assert.deepEqual(scene.find(link),{type:"sphere",index:3,transparent:false});
  const changed = new SceneLinks();
  changed.append(7,mixed.meshes);
  assert.equal(changed.find(link,picked),undefined);
  changed.append(9,parseSceneUpdate({entities:[{id:"object",arrows:[{}]}]}).meshes);
  assert.deepEqual(changed.find(link,picked),{type:"cone",index:0,transparent:false});
  const replaced = new SceneLinks();
  replaced.append(9,parseSceneUpdate({entities:[{id:"object",cubes:[{color:shade}]}]}).meshes);
  assert.deepEqual(replaced.find(link,picked),{type:"cube",index:0,transparent:true});
});
