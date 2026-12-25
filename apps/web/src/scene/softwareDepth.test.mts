import assert from "node:assert/strict";
import {test} from "node:test";
import {parseSceneUpdate, type SceneEntity} from "./parse.ts";
import {SoftwareDepth} from "./softwareDepth.ts";

const red={r:1,g:0,b:0,a:1}, blue={r:0,g:0,b:1,a:1};
const pose=(z:number)=>({position:{x:0,y:0,z}});
const size={x:.9,y:.9,z:.16};
const identity=Float32Array.of(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1);
const center=(buffer:SoftwareDepth)=>Array.from(buffer.pixels.slice((32*64+32)*4,(32*64+32)*4+4));
function render(entity:SceneEntity,mvp=identity) {
  const surface=new SoftwareDepth(64,64,new Uint8ClampedArray(64*64*4));
  surface.render(parseSceneUpdate({entities:[entity]}),mvp,.55);
  return surface;
}
const cube=(z:number)=>({pose:pose(z),size,color:red});

test("solid parts occlude later spheres, struts and wires independently of submission order",()=>{
  const scene={cubes:[cube(-.5)],spheres:[{pose:pose(.1),size:{...size,z:.5},color:blue}],
    cylinders:[{pose:pose(.4),size,color:blue}]};
  const surface=render(scene);
  assert.ok(center(surface)[0]>100);
  assert.deepEqual(center(surface).slice(1),[0,0,255]);
  assert.equal(surface.visible(32,32,.25),false);
  assert.equal(surface.visible(32,32,-.8),true);
  const flipped=identity.slice();
  flipped[10]=-1;
  const rear=center(render(scene,flipped));
  assert.ok(rear[2]>100 && rear[0]===0);
  surface.render(parseSceneUpdate({entities:[]}),identity,.55);
  assert.deepEqual(center(surface),[0,0,0,0]);
  assert.equal(surface.visible(32,32,.25),true);
});

test("depth is interpolated across a face, including where it cuts through the housing",()=>{
  const parts={cubes:[cube(0)],triangles:[{color:blue,points:[
    {x:-.8,y:-.7,z:-.8},{x:.8,y:-.7,z:.8},{x:0,y:.8,z:0}]}]};
  const {pixels}=render(parts);
  const at=(x:number)=>Array.from(pixels.slice(4*(32*64+x),4*(32*64+x)+3));
  assert.deepEqual(at(25),[0,0,255]);
  assert.ok(at(39)[0]>100 && at(39)[2]===0);
});

test("near-plane clipping retains the visible area and glass behind a solid cannot tint it",()=>{
  const glass=(z:number)=>({color:{...blue,a:.5},points:[
    {x:-1,y:-1,z},{x:1,y:-1,z},{x:0,y:1,z}]});
  const front=center(render({cubes:[cube(0)],triangles:[glass(-.55)]}));
  const behind=center(render({cubes:[cube(0)],triangles:[glass(.55)]}));
  assert.ok(front[0]>0 && front[2]>120 && front[3]===255);
  assert.equal(behind[2],0);
  const slice=glass(0);
  slice.points[2].z=-1.5;
  assert.deepEqual(center(render({triangles:[slice]})),[0,0,255,128]);
  slice.points[0].z=-1.1;
  const clipped=render({triangles:[slice]});
  assert.equal(clipped.pixels[(47*64+43)*4+3],128);
  assert.deepEqual(center(render({triangles:[glass(-2)]})),[0,0,0,0]);
});
