import type {FrameXform} from "../scene/parse";
import type {Triple} from "./types";
import {bodySite} from "../pro/robot/course.ts";
import {obj, valid, vec} from "../robot/robotData.ts";
import {readFeet} from "../pro/robot/analysis.ts";
import {jointNames} from "./builtins.ts";

const {cos,sin,atan2,PI}=Math;
const rad=PI/180;
const origin:Triple=[0,0,0];

function mount(t:Triple,rpy:Triple):FrameXform {
  const rotate=bodySite(origin,rpy);
  const [a,b,c]=rotate(1,0,0), [d,e,f]=rotate(0,1,0), [g,h,i]=rotate(0,0,1);
  return {t,m:Float32Array.of(a,d,g,b,e,h,c,f,i)};
}

/** These samples publish a world-space robot rather than a local body with a
 * world transform. Their camera target (shape.origin) is NOT a mounting pose. */
export function demoMount(data:Record<string,unknown>):FrameXform|undefined {
  if(data.deviceType==="force" && data.synthetic===true && data.frame_id==="base_link")
    return mount([0,0,0],origin);
  if(data.deviceType==="mobile-pick" && data.base_pose==null) {
    const raw=obj(data.mobile), base=vec(raw.base);
    if(base && raw.frame_id==="odom" && valid(raw.baseYaw))return mount(base,[0,0,raw.baseYaw]);
  }
  if(data.frame_id!=="odom" || (data.demoCourse!=="level" && data.demoCourse!=="ramp"))return;
  const p=vec(data.body), rpy=vec(data.rpy);
  if(p && rpy && valid(data.groundZ))return mount([p[0],p[1],data.groundZ],rpy);
}

/** Force-control FK uses a vertical shoulder reference and an X-Y-X wrist.
 * Re-express the actual tool frame on the model's Y-X-Z wrist. This matches
 * tool orientation, not the TCP position of arms with different link lengths. */
function forceAngles([yaw,shoulder,elbow,roll,bend,tool]:number[]) {
  const sr=sin(roll),cr=cos(roll),sb=sin(bend),cb=cos(bend),st=sin(tool),ct=cos(tool);
  // From roadWorldRobot.ts in forearm coordinates. Tool approach = -Z,
  // jaw opening = +Y, and +X is their cross product.
  const ex=cb, ey=sr*sb, ez=-cr*sb;
  const jx=-sb*ct, jy=cb*sr*ct-cr*st, jz=-cb*cr*ct-sr*st;
  const planar=Math.hypot(ex,ez);
  const pitch=planar>1e-9 ? atan2(-ex,-ez) : 0;
  const twist=atan2(ey,planar);
  // At gimbal lock the two outer rotations share an axis.
  const spin=planar>1e-9 ? atan2(ez*jx-ex*jz,jy) : atan2(-jx,ey*jz-ez*jy);
  return [yaw,shoulder-PI/2,elbow,pitch,twist,spin];
}

export function demoAngles(shape:string,data:Record<string,unknown>):Map<string,number> {
  const out=new Map<string,number>();
  if(shape==="arm" && data.deviceType==="force" && data.synthetic===true && data.frame_id==="base_link"){
    const q=data.joint_rad;
    if(Array.isArray(q) && q.length===6 && q.every(valid)){
      const a=forceAngles(q);
      jointNames(shape).forEach((name,i)=>out.set(name,a[i]));
    }
  }
  if(shape==="quadruped" && data.deviceType==="quadruped" && data.frame_id==="odom" && data.demoCourse==="level"){
    // Same signed sagittal projections as the demo encoders. Do not use
    // desired motion or synthesize missing foot coordinates.
    for(const {id,hip,knee,position} of readFeet(data)) {
      if(!hip || !knee || !position || !["FL","FR","RL","RR"].includes(id))continue;
      if((hip[0]===knee[0] && hip[2]===knee[2]) ||
          (knee[0]===position[0] && knee[2]===position[2]))continue;
      const upper=atan2(hip[0]-knee[0],hip[2]-knee[2]);
      out.set(id+"_hip",upper);
      out.set(id+"_knee",atan2(knee[0]-position[0],knee[2]-position[2])-upper);
    }
  }
  if(shape==="wheeled" && data.deviceType==="mobile-pick"){
    const wheel=obj(data.mobile).wheelRad;
    if(valid(wheel))for(const id of jointNames(shape))out.set(id,wheel);
  }
  const flight=shape==="quad" && data.deviceType==="quad-flight" || shape==="plane" && data.deviceType==="fixed-wing";
  if(flight && obj(data.camera).mount==="body-frd") {
    const {gimbal_roll_deg:r,gimbal_pitch_deg:p,gimbal_yaw_deg:y}=data;
    if(valid(r) && valid(p) && valid(y)) {
      // Forward/right/down to forward/left/up.
      out.set("gimbal_roll",r*rad);
      out.set("gimbal_pitch",-p*rad);
      out.set("gimbal_yaw",-y*rad);
    }
  }
  if(shape==="boat" && (data.deviceType==="usv" || data.deviceType==="harbor-ais") && valid(data.rudder_deg))
    out.set("rudder_joint",data.rudder_deg*rad);
  return out;
}
