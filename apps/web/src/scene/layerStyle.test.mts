import assert from "node:assert/strict";
import {test} from "node:test";
import {createServer} from "vite";
import {resolveSceneStyle, type ScenePaint} from "./appearance.ts";
import {sample} from "../pro/nav/samples.ts";
import {sample as robotSample} from "../pro/robot/samples.ts";
import {urdfToEntities, type UrdfModel} from "../ros/urdf.ts";

// The layer modules also import the app's datasource and renderer. Use Vite
// resolution without opening HTTP/HMR ports or watching the working tree.
test("restyling a paused scene reuses telemetry and preserves robot poses and mesh framing",async t=>{
  const server=await createServer({configFile:false,appType:"custom",optimizeDeps:{noDiscovery:true},
    server:{middlewareMode:true,watch:null,ws:false,hmr:false}});
  t.after(()=>server.close());
  const {DeviceLayer}=await server.ssrLoadModule("/src/scene/deviceLayer.ts");
  const {RobotLayer,robotCamera}=await server.ssrLoadModule("/src/robot/robotScene.ts");

  await t.test("quadruped labels clear all feet in the initial oblique camera",async()=>{
    const {buildCamera}=await server.ssrLoadModule("/src/scene/renderer.ts");
    const at=13e9;
    const data=robotSample("quad-load",13);
    const source={latest_log_time:()=>at,decodedAt:()=>data};
    const {scene,target}=new DeviceLayer().build(source,{id:1,topic:"/telemetry"},at,"FL",{},
      resolveSceneStyle({},"dark").forTopic(),at);
    const m=buildCamera(scene,{target,yaw:-1.04,pitch:.47,dist:1.34,mode2D:false},680/440);
    const project=([x,y,z]:number[])=>{
      const [u,v,,w]=[0,1,2,3].map(i=>m[i]*x+m[i+4]*y+m[i+8]*z+m[i+12]);
      return [340*u/w,220*v/w];
    };
    for(let i=0;i<scene.texts.labels.length;i++){
      const [x,y]=project(scene.texts.vertexData.subarray(44*i,44*i+3));
      for(const foot of data.feet as {position:number[]}[]){
        const [u,v]=project(foot.position);
        assert.ok(Math.hypot(u-x,v-y)>22,scene.texts.labels[i]);
      }
    }
  });

  await t.test("sample reuse, invalidation, retrying unavailable records and explicit cleanup",()=>{
    let reads=0,stamp=1e9,valid=true;
    const source={
      latest_log_time:()=>stamp,
      decodedAt(){reads++;return valid?sample("quad-flight",stamp/1e9):{};}
    };
    const layer=new DeviceLayer();
    const build=(theme:"dark"|"light",id=1,ds=source,at=2e9)=>layer.build(ds,{id,topic:"/telemetry"},at,"",{},
      resolveSceneStyle({},theme).forTopic(),stamp);
    const dark=build("dark"),light=build("light");
    assert.equal(reads,1);
    assert.deepEqual(dark.status,light.status);
    assert.notDeepEqual(dark.scene.meshes.cube.opaque.vertexData,light.scene.meshes.cube.opaque.vertexData);
    stamp=1.5e9;
    build("dark");
    assert.equal(reads,2);
    build("light",2);
    assert.equal(reads,3);
    const other={...source};
    build("light",2,other);
    assert.equal(reads,4);
    layer.clear();
    valid=false;
    assert.equal(build("light",2,other),undefined);
    valid=true;
    assert.ok(build("light",2,other));
    assert.equal(reads,6);
    assert.equal(build("light",2,other,5e9),undefined);
    assert.equal(reads,7);
  });

  await t.test("URDF link/joint roles, selection, trail, goal, pose axes, mesh-only camera and cleanup",()=>{
    const origin={xyz:[0,0,0],rpy:[0,0,0]} as const;
    const visual={type:"mesh",origin,size:[1,1,1],color:[.5,.5,.5,1],meshUrl:"mesh"};
    const model={name:"arm",root:"base",links:[{name:"base",visuals:[visual]},{name:"tip",visuals:[visual]}],
      joints:[{name:"joint",type:"revolute",parent:"base",child:"tip",origin,axis:[0,0,1]}]} as UrdfModel;
    const robot={model,settings:{mode:"fk",trail:true,tip:"tip"},positions:new Map([["joint",.1]]),
      entities:urdfToEntities(model),selectedJoint:""};
    const original=structuredClone(robot.entities);
    const meshes=new Map([["mesh",{positions:Float32Array.of(0,0,0,1,0,0,0,1,0),indices:Uint32Array.of(0,1,2),
      vertexCount:3,color:visual.color}]]);
    const layer=new RobotLayer(),roles=new Set<string>();
    function draw(time:number,surface:"solid"|"wire"|"outline"){
      const paint:ScenePaint={paint(role,color,entity){
        roles.add(role);
        if(role==="joint")assert.equal((entity as {joint:string}).joint,"joint");
        return {...color,lineWidth:2,surface,textScale:1};
      }};
      return layer.build(robot,meshes,new Map(),"base",{},time,[{frame:"base",p:[1,0,0],q:[0,0,0,1]}],paint);
    }
    const wire=draw(0,"wire"),solid=draw(1e8,"solid");
    assert.deepEqual(roles,new Set(["robot","joint","path","goal","pose"]));
    const a=robotCamera(wire,1,false),b=robotCamera(solid,1,false);
    for(const [i,n] of a.target.entries())assert(Math.abs(n-b.target[i])<1e-6);
    assert(Math.abs(a.dist-b.dist)<1e-6);
    assert.equal(layer.hits.length,1);
    robot.selectedJoint="joint";
    draw(2e8,"outline");
    assert(roles.has("selected"));
    assert.deepEqual(robot.entities,original);
    layer.clear();
    assert.equal(layer.hits.length,0);
  });
});
