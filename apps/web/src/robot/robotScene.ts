import {INSTANCE_STRIDE,parseSceneUpdate, type FrameXform, type ParseVisibility, type SceneEntity} from "../scene/parse";
import type {ScenePaint} from "../scene/appearance";
import {invert4} from "../scene/measure";
import type {GltfMesh} from "../scene/gltf";
import {rpyToQuat, type UrdfModel} from "../ros/urdf";
import {compose, poses, rigid} from "./kinematics";
import type {Robot} from "./useRobot";
import type {Pose} from "./robotData";

type Vec = [number,number,number];
type Box = {min:Vec; max:Vec};
type LinkHit = Box & {joint:string; pose:FrameXform};
const bounds = new WeakMap<GltfMesh,Box>();
function boundsOf(mesh:GltfMesh) {
  const cached = bounds.get(mesh);
  if (cached) return cached;
  const min:Vec=[Infinity,Infinity,Infinity], max:Vec=[-Infinity,-Infinity,-Infinity];
  for (let i=0; i<mesh.positions.length; i++) {
    const a=i%3, v=mesh.positions[i];
    min[a]=Math.min(min[a],v);
    max[a]=Math.max(max[a],v);
  }
  bounds.set(mesh,{min,max});
  return {min,max};
}

/** Ray cast against oriented visual bounds, using the same projection as the renderer. */
export function pickLink(links:LinkHit[], mvp: Float32Array, x:number, y:number) {
  const inv=invert4(mvp);
  if (!inv) return;
  function at(z:number, inv:Float32Array) {
    const w=inv[3]*x+inv[7]*y+inv[11]*z+inv[15];
    return [0,1,2].map(i=>(inv[i]*x+inv[i+4]*y+inv[i+8]*z+inv[i+12])/w);
  }
  const from=at(0,inv), to=at(1,inv);
  let best=Infinity, selected:string|undefined;
  for (const {pose:{m,t},min,max,joint} of links) {
    let near=0, far=1;
    for (let a=0; a<3; a++) {
      const local=(p:number[])=>m[a]*(p[0]-t[0])+m[3+a]*(p[1]-t[1])+m[6+a]*(p[2]-t[2]);
      const o=local(from), d=local(to)-o;
      if (Math.abs(d)<1e-9) {
        if (o<min[a] || o>max[a]) { near=Infinity; break; }
        continue;
      }
      const enter=(min[a]-o)/d, exit=(max[a]-o)/d;
      near=Math.max(near,Math.min(enter,exit));
      far=Math.min(far,Math.max(enter,exit));
    }
    if (near<=far && near<best) { best=near; selected=joint; }
  }
  return selected;
}

type PathPoint = {time:number; pos:Vec};
export class RobotLayer {
  hits:LinkHit[]=[];
  missing:string[]=[];
  private previous?:UrdfModel;
  private key="";
  private paths=new Map<string,PathPoint[]>();

  clear() {
    this.hits=[];
    this.missing=[];
    this.paths.clear();
    this.previous=undefined;
  }

  build(robot:Robot, meshes:Map<string,GltfMesh>, tf:Map<string,FrameXform>, fixed:string,
        vis:ParseVisibility, time:number, goals:Pose[], renderStyle?:ScenePaint, hideBody=false) {
    this.hits=[];
    this.missing=[];
    const {model,settings}=robot;
    if (!model) {this.clear(); return;}
    const key=[fixed,settings.mode,settings.trail,settings.tip,robot.jointId].join("|");
    if (this.key!==key || this.previous!==model) this.paths.clear();
    this.key=key;
    this.previous=model;
    const posesByName=poses(model,robot.positions,settings.mode,tf,fixed || model.root);
    const joints=new Map(model.joints.map(j=>[j.child,j]));
    const entities:Record<string,unknown>[]=[];
    const visible=new Set<string>();
    for (const link of model.links) {
      const pose=posesByName.get(link.name);
      if (!pose) {
        if (link.visuals.length) this.missing.push(link.name);
        continue;
      }
      visible.add(link.name);
      const joint=joints.get(link.name)?.name;
      if (!joint || hideBody) continue;
      for (const v of link.visuals) {
        if ((v.type==="box" && vis.cubes===false) || (v.type==="sphere" && vis.spheres===false) ||
            (v.type==="cylinder" && vis.cylinders===false) || (v.type==="mesh" && vis.triangles===false)) continue;
        const mesh=v.meshUrl && meshes.get(v.meshUrl);
        if (v.type==="mesh" && !mesh) continue;
        const local=mesh ? boundsOf(mesh) : {min:[-.5,-.5,-.5],max:[.5,.5,.5]};
        const a=local.min.map((n,i)=>n*v.size[i]);
        const b=local.max.map((n,i)=>n*v.size[i]);
        this.hits.push({
          joint,pose:compose(pose,rigid(v.origin.xyz,rpyToQuat(v.origin.rpy))),
          min:a.map((n,i)=>Math.min(n,b[i])) as Vec, max:a.map((n,i)=>Math.max(n,b[i])) as Vec,
        });
      }
    }
    const highlight=model.joints.find(j=>j.name===robot.selectedJoint)?.child;
    for (const e of hideBody ? [] : robot.entities) {
      const name=String(e.frame_id);
      if (!visible.has(name)) continue;
      const joint=joints.get(name);
      // Use the actual URDF joint-to-child relation, independent of link naming.
      const sceneRole=name===highlight?"selected":joint && joint.type!=="fixed"?"joint":"robot";
      const styled:Record<string,unknown>={...e,sceneRole,link:name,joint:joint?.name,jointType:joint?.type};
      if (name===highlight) {
        for (const k of ["models","cubes","spheres","cylinders"]) {
          const array=e[k];
          if (Array.isArray(array)) styled[k]=array.map(p=>({...p,color:{r:1,g:.66,b:.1,a:1}}));
        }
      }
      entities.push(styled);
    }
    if (settings.trail && vis.lines!==false) {
      for (const link of model.links) {
        if (settings.tip ? link.name!==settings.tip : !/(?:^|[_/])(tcp|tool0|ee_link|end_effector)$/i.test(link.name)) continue;
        const p=posesByName.get(link.name);
        if (!p) {this.paths.delete(link.name);continue;}
        const path=this.paths.get(link.name) ?? [];
        this.paths.set(link.name,path);
        const last=path.at(-1);
        if (last && (time<last.time || time-last.time>500_000_000)) path.length=0;
        if (last?.time===time) path.pop();
        path.push({time,pos:p.t});
        while (path.length>512 || path[0].time<time-5e9) path.shift();
        if (path.length>1) entities.push({sceneRole:"path",link:link.name,lines:[{
          type:0,color:{r:.1,g:.8,b:.95,a:1},
          points:path.map(({pos:[x,y,z]})=>({x,y,z})),
        }]});
      }
    }
    if (vis.poses!==false) for (const goal of goals) {
      if (!goal.p || !goal.q) continue;
      const frame=goal.frame;
      if (!posesByName.has(frame) && !tf.has(frame)) { this.missing.push(frame); continue; }
      const [x,y,z]=goal.p;
      const [qx,qy,qz,qw]=goal.q;
      const pose={position:{x,y,z},orientation:{x:qx,y:qy,z:qz,w:qw}};
      const ring=Array.from({length:25},(_,i)=>({
        x:.036*Math.cos(Math.PI*i/12), y:.036*Math.sin(Math.PI*i/12), z:0,
      }));
      const lines:SceneEntity["lines"]=[{pose,type:0,sceneRole:"goal",color:{r:1,g:.6,b:.1,a:1},points:ring}];
      for (let axis=0;axis<3;axis++) {
        lines.push({pose,type:0,sceneRole:"pose",color:{r:axis===0?1:.2,g:axis===1?1:.2,b:axis===2?1:.2,a:1},
          points:[{x:0,y:0,z:0},{x:axis===0 ? .095 : 0,y:axis===1 ? .095 : 0,z:axis===2 ? .095 : 0}]});
      }
      entities.push({frame_id:frame,sceneRole:"goal",lines});
    }
    return parseSceneUpdate({entities},id=>posesByName.get(id) ?? tf.get(id) ?? null,vis,
      m=>m.url ? meshes.get(m.url) : null,renderStyle);
  }
}

/** Initial framing uses physical visual bounds, not the renderer's one-metre
 * minimum radius. Compute once on load or explicit Home, never while moving. */
export function robotCamera(scene:{meshes:import("../scene/parse").ParsedScene["meshes"];
    triangles:import("../scene/parse").SceneTriangles}, aspect:number, navigation:boolean) {
  const min:Vec=[Infinity,Infinity,Infinity], max:Vec=[-Infinity,-Infinity,-Infinity];
  function include(i:number,n:number,r=0) {
    min[i]=Math.min(min[i],n-r);
    max[i]=Math.max(max[i],n+r);
  }
  for (const mesh of Object.values(scene.meshes)) {
    for (const {count,vertexData:v} of [mesh.opaque,mesh.transparent]) {
      for (let k=0;k<count;k++) {
        const at=k*INSTANCE_STRIDE;
        for (let i=0;i<3;i++) {
          const m=at+i*3;
          const r=.5*(Math.abs(v[m]*v[at+12])+Math.abs(v[m+1]*v[at+13])+Math.abs(v[m+2]*v[at+14]));
          include(i,v[at+9+i],r);
        }
      }
    }
  }
  const triangles=scene.triangles.vertexData;
  for (let at=0;at<triangles.length;at+=7) for (let i=0;i<3;i++) include(i,triangles[at+i]);
  const wire=scene.triangles.wireBounds;
  if (wire) {
    include(0,wire.minX); include(0,wire.maxX);
    include(1,wire.minY); include(1,wire.maxY);
    include(2,wire.minZ); include(2,wire.maxZ);
  }
  if (!min.every(Number.isFinite)) return;
  const [dx,dy,dz]=max.map((v,i)=>v-min[i]);
  const target=min.map((v,i)=>(v+max[i])*.5) as Vec;
  const upright=dz>Math.max(dx,dy)*1.2;
  // Look across the arm rather than down its reach. A taller biped is
  // easier to inspect looking toward its front, with both wrists in view.
  const yaw=navigation ? -1.19 : upright ? -.5 : 1.75;
  const pitch=navigation ? .95 : upright ? .24 : .36;
  const width=dx*Math.abs(Math.sin(yaw))+dy*Math.abs(Math.cos(yaw));
  const depth=dx*Math.abs(Math.cos(yaw))+dy*Math.abs(Math.sin(yaw));
  const height=dz*Math.cos(pitch)+depth*Math.sin(pitch);
  // Leave room for the end effector to swing towards the viewer. A close
  // fit around the first pose would crop the gripper during a transfer.
  const dist=Math.max(.35,Math.max(height,width/Math.max(.4,aspect))*(navigation ? 1.32 : upright ? 1.18 : 1.56));
  return {target,yaw,pitch,dist};
}
