import {rpyToQuat, type UrdfModel} from "../ros/urdf.ts";
import {compose, poses, rigid} from "./kinematics.ts";
import type {Joint, Vec} from "./robotData.ts";

type Piece = {link:string; joint?:string; depth:number; outline:string; tone:number};
type Pivot = {x:number; y:number; joint:string; depth:number};

// Orthographic projection of the actual URDF at the feedback sample. Draw
// primitives far-to-near so crossing arms don't inherit the file's link order.
export function jointDiagram(model:UrdfModel, rows:Map<string,Joint>, body:boolean) {
  const positions = new Map<string,number>();
  for (const [name,j] of rows) if (j.position!=null && Number.isFinite(j.position)) positions.set(name,j.position);
  const frames=poses(model,positions);
  const incoming = new Map(model.joints.map(j=>[j.child,j]));
  const pieces:Piece[] = [], pivots:Pivot[] = [];
  const azimuth = body ? 1.19 : .39;
  const co = Math.cos(azimuth), si = Math.sin(azimuth);
  const project=([x,y,z]:Vec)=>{
    const forward=x*si-y*co;
    return {x:x*co+y*si,y:.28*forward-.96*z,depth:.96*forward+.28*z};
  };
  let x0=Infinity, x1=-Infinity, y0=Infinity, y1=-Infinity;
  for (const link of model.links) {
    const frame=frames.get(link.name);
    if (!frame) continue;
    const edge=incoming.get(link.name);
    const joint=edge?.type!=="fixed" ? edge?.name : undefined;
    if (joint && positions.has(joint)) pivots.push({...project(frame.t),joint});
    for (const visual of link.visuals) {
      // A mesh scale isn't a physical extent. Omit it instead of making up a box.
      if (visual.type==="mesh") continue;
      const {xyz,rpy}=visual.origin;
      const {m,t}=compose(frame,rigid(xyz,rpyToQuat(rpy)));
      const {x,y,depth}=project(t);
      const vertex=(a:number,b:number,c:number)=>{
        const p=project([t[0]+a*m[0]+b*m[1]+c*m[2],t[1]+a*m[3]+b*m[4]+c*m[5],t[2]+a*m[6]+b*m[7]+c*m[8]]);
        x0=Math.min(x0,p.x);x1=Math.max(x1,p.x);y0=Math.min(y0,p.y);y1=Math.max(y1,p.y);
        return p;
      };
      const [u,v,w]=visual.size.map(size=>size/2);
      const part=(outline:string,tone:number)=>pieces.push({joint,link:link.name,depth,outline,tone});
      if (visual.type==="box") {
        const corners=Array.from({length:8},(_,i)=>vertex(i&1?u:-u,i&2?v:-v,i&4?w:-w));
        for (const [i,j,k] of [[1,2,4],[2,4,1],[4,1,2]]) {
          const start=corners[i].depth>depth ? i : 0;
          const face=[start,start+j,start+j+k,start+k].map(n=>corners[n]);
          part("M"+face.map(p=>p.x+","+p.y).join("L")+"Z",i);
        }
      } else {
        // Rounded link between the two end planes, including the foreshortening
        // of the joint housings. A sphere projects as a disc in every view.
        const half=visual.type==="sphere"?0:Math.max(0,w-u*.65);
        const a=vertex(0,0,-half),b=vertex(0,0,half);
        const angle=Math.atan2(b.y-a.y,b.x-a.x),dx=u*Math.sin(angle),dy=-u*Math.cos(angle);
        const arc="A"+u+","+u+" 0 0 1 ";
        part("M"+(a.x+dx)+","+(a.y+dy)+"L"+(b.x+dx)+","+(b.y+dy)+arc+(b.x-dx)+","+(b.y-dy)
          +"L"+(a.x-dx)+","+(a.y-dy)+arc+(a.x+dx)+","+(a.y+dy)+"Z",0);
        x0=Math.min(x0,x-u);x1=Math.max(x1,x+u);y0=Math.min(y0,y-u);y1=Math.max(y1,y+u);
      }
    }
  }
  if (!pivots.length || !pieces.length || !Number.isFinite(x0+x1+y0+y1)) return;
  const span=Math.max(x1-x0,y1-y0);
  if (span<=0) return;
  const pad=.07*span;
  return {
    pieces:pieces.sort((a,b)=>a.depth-b.depth), pivots:pivots.sort((a,b)=>a.depth-b.depth),
    viewBox:[x0-pad,y0-pad,x1-x0+2*pad,y1-y0+2*pad].join(" "), radius:.024*span,
    missing:model.joints.some(j=>j.type!=="fixed" && !frames.has(j.child)),
  };
}
