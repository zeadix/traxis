import assert from "node:assert/strict";
import test from "node:test";
import {buildBuiltin, builtins, jointNames} from "../models/builtins.ts";
import {demoAngles, demoMount} from "../models/demoMotion.ts";
import {parseModelSpecs} from "../extensions/modelManifest.ts";
import {modelPackages} from "../../../../registry/models.mjs";
import {sample as fly} from "../pro/nav/samples.ts";
import {sample as walk, jointState} from "../pro/robot/samples.ts";
import {forceShape} from "./roadWorldRobot.ts";
import {parseSceneUpdate} from "./parse.ts";
import {SoftwareDepth} from "./softwareDepth.ts";

const detail=e=>e.cubes.length+e.spheres.length+e.cylinders.length+e.triangles.length;
const signature=e=>JSON.stringify([e.cubes,e.spheres,e.cylinders,e.triangles],(key,value)=>key==="color"?undefined:value);
const close=(a,b,epsilon=1e-6)=>assert.ok(Math.abs(a-b)<epsilon,a+" != "+b);
const find=id=>builtins.find(s=>s.id===id);

test("the local library and official packs have distinct geometry and drawable near and far views",()=>{
  const packs=modelPackages().flatMap(p=>p.manifest.contributes.models);
  assert.equal(packs.length,12);
  assert.equal(builtins.length,15);
  const shapes=new Set<string>();
  const preview=new SoftwareDepth(96,96,new Uint8ClampedArray(96*96*4));
  for(const spec of parseModelSpecs([...builtins,...packs])) {
    const e=buildBuiltin(spec);
    const far=buildBuiltin(spec,{},true);
    assert.ok(detail(e)>detail(far),spec.id+" LOD");
    assert.ok(!shapes.has(signature(e)),spec.id);
    shapes.add(signature(e));
    if(spec.kit)assert.notEqual(signature(e),signature(buildBuiltin({...spec,kit:undefined})),spec.id);
    for(const model of [e,far]) {
      const scene=parseSceneUpdate({entities:[model]});
      const [x,y,z]=scene.center, m=1.5/Math.max(...spec.size);
      const view=Float32Array.of(.8*m,-.3*m,-.2*m,0, .6*m,.4*m,.25*m,0, 0,.85*m,-.15*m,0,
        -(.8*x+.6*y)*m,(.3*x-.4*y-.85*z)*m,(.2*x-.25*y+.15*z)*m,1);
      assert.ok(scene.triangles.vertexData.every(Number.isFinite));
      for(const mesh of Object.values(scene.meshes))assert.ok(mesh.opaque.vertexData.every(Number.isFinite));
      preview.render(scene,view,.7);
      assert.ok(preview.pixels.some((alpha,i)=>i%4===3 && alpha===255),spec.id);
    }
  }
});

test("units, colour, independent joint inputs and empty or malformed model data",()=>{
  for(const s of builtins) {
    const e=buildBuiltin(s);
    const unit=buildBuiltin({...s,size:s.size.map(v=>v*2)});
    for(const group of ["cubes","spheres","cylinders"])for(const [i,v] of e[group].entries()){
      for(const k of ["x","y","z"]){
        close(unit[group][i].pose.position[k],v.pose.position[k]*2);
        close(unit[group][i].size[k],v.size[k]*2);
      }
    }
    const names=jointNames(s.shape);
    assert.deepEqual(names,s.joints);
    for(const name of names){
      assert.notEqual(signature(e),signature(buildBuiltin(s,{[name]:.4321})),s.shape+" "+name);
      assert.deepEqual(e,buildBuiltin(s,{[name]:NaN}));
    }
    const green=buildBuiltin({...s,color:"#00ff00"});
    assert.notDeepEqual(e,green);
    assert.equal(signature(e),signature(green));
    assert.deepEqual(e,buildBuiltin(s));
  }
  assert.deepEqual(jointNames("__proto__"),[]);
  assert.deepEqual(buildBuiltin({...builtins[0],shape:"toString"}),{});
  for(const size of [[],[0,1,1],[1,-1,1],[1,1,Infinity],[NaN,1,1]])assert.deepEqual(buildBuiltin({...builtins[0],size}),{});
});

test("quadruped joints match demo encoders and a lost knee never falls back to a target",()=>{
  for(const id of ["quadruped","quad-load"])for(const t of [0,2.11,9.28,12.04,26.54]){
    const pose=walk(id,t), mount=demoMount(pose), measured=jointState(pose);
    const q=demoAngles("quadruped",pose);
    assert.equal(q.size,8);
    assert.deepEqual(mount.t,[...pose.body.slice(0,2),pose.groundZ]);
    measured.name.forEach((name,i)=>close(q.get(name),measured.position[i],.000006));
    const missing=demoAngles("quadruped",{...pose,feet:pose.feet.map((f,i)=>i?f:{...f,knee:undefined})});
    assert.equal(missing.size,6);
    assert.ok(!missing.has("FL_knee"));
    assert.equal(demoMount({...pose,groundZ:undefined}),undefined);
    assert.equal(demoMount({...pose,rpy:undefined}),undefined);
  }
  assert.equal(demoAngles("quadruped",walk("hexapod",1)).size,0);
  assert.equal(demoAngles("humanoid",walk("biped",.05)).size,0);
  const mobile=walk("mobile-pick",4);
  assert.deepEqual(demoMount(mobile).t,mobile.mobile.base);
  assert.equal(demoAngles("wheeled",mobile).get("left_wheel_joint"),mobile.mobile.wheelRad);
  assert.equal(demoMount(walk("bimanual",1)),undefined);
});

test("camera axes follow FRD telemetry, rudder uses feedback, RPM alone never means an angle",()=>{
  for(const [id,shape] of [["quad-flight","quad"],["fixed-wing","plane"]]){
    const row=fly(id,7);
    const q=demoAngles(shape,row);
    close(q.get("gimbal_pitch"),-row.gimbal_pitch_deg*Math.PI/180);
    close(q.get("gimbal_yaw"),-row.gimbal_yaw_deg*Math.PI/180);
    close(q.get("gimbal_roll"),row.gimbal_roll_deg*Math.PI/180);
    assert.equal(q.size,3);
    assert.equal(demoAngles(shape,{...row,camera:{}}).size,0);
    assert.equal(demoAngles(shape,{...row,gimbal_roll_deg:undefined}).size,0);
  }
  const ship=fly("harbor-ais",12);
  close(demoAngles("boat",ship).get("rudder_joint"),ship.rudder_deg*Math.PI/180);
  assert.equal(demoAngles("boat",{...ship,rudder_deg:null}).size,0);
});

test("force tool and jaw axes are preserved across different wrist conventions and singularities",()=>{
  const input={synthetic:true,deviceType:"force",frame_id:"base_link"};
  assert.deepEqual(demoMount(input).t,[0,0,0]);
  assert.equal(demoAngles("arm",{...input,joint_rad:[0,1,0,0,null,0]}).size,0);
  assert.equal(demoAngles("arm",{...input,synthetic:false,joint_rad:[0,1,0,0,0,0]}).size,0);
  for(const roll of [.498,0,Math.PI/2,-Math.PI/2])for(const bend of [0,.775,Math.PI/2]){
    const row={...input,joint_rad:[.849,.562,1.149,roll,bend,-.18]};
    const q=Object.fromEntries(demoAngles("arm",row));
    const source=forceShape({value:row,ns:0},[],"");
    const target=buildBuiltin(find("arm"),q);
    const {x,y,z,w}=target.cubes.at(-1).pose.orientation;
    const approach=[-2*(x*z+w*y),-2*(y*z-w*x),-1+2*(x*x+y*y)];
    const jaw=[2*(x*y-w*z),1-2*(x*x+z*z),2*(y*z+w*x)];
    const start=source.picks[4].center,end=source.picks[5].center;
    const l=source.entity.cylinders.at(-5).pose.position, r=source.entity.cylinders.at(-2).pose.position;
    const toolDiff=[l.x-r.x,l.y-r.y,l.z-r.z];
    for(let i=0;i<3;i++){
      close(approach[i],(end[i]-start[i])/.143);
      close(jaw[i],toolDiff[i]/.126);
    }
  }
});
