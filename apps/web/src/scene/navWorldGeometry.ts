import type {SceneEntity} from "./parse";
import type {SceneRole} from "./appearance";
import type {XYZ} from "../pro/nav/navigation";
import {xyz,pose} from "./robotWorldPrimitives.ts";

// Source colors are also used in original-data mode. The semantic roles allow
// the panel's light/dark palettes and user overrides to recolor each layer.
const colors = {
  lane:0x7487a0, vehicle:0x8da4b8, ego:0x297bec, path:0x08af90, goal:0xf18b30,
  drone:0x8469de, vessel:0x168ac5, measure:0x1ba8b9, joint:0x3d5977, obstacle:0xc95570,
};
type Ink = keyof typeof colors & SceneRole;
function paint(sceneRole:Ink, a=1) {
  const c = colors[sceneRole];
  return {sceneRole, color:{r:(c>>16)/255,g:((c>>8)&255)/255,b:(c&255)/255,a}};
}

export function ring([x,y,z]:XYZ,r:number,n=32):XYZ[] {
  return Array.from({length:n}, (_,i)=>[x+r*Math.cos(i*2*Math.PI/n),y+r*Math.sin(i*2*Math.PI/n),z]);
}
export class Drawing {
  readonly entity: SceneEntity;
  constructor(id:string) { this.entity={id}; }
  line(points:XYZ[], ink:Ink, opacity=1, type=0) {
    if (points.length>1) (this.entity.lines??=[]).push({points:points.map(xyz),type,...paint(ink,opacity)});
  }
  faces(points:XYZ[], ink:Ink, opacity:number, indices?:number[]) {
    if (points.length) (this.entity.triangles??=[]).push({points:points.map(xyz),indices,...paint(ink,opacity)});
  }
  box(p:XYZ,size:XYZ,ink:Ink,opacity=1,yaw=0) {
    (this.entity.cubes??=[]).push({pose:pose(p,[0,0,yaw]),size:xyz(size),...paint(ink,opacity)});
  }
  dot(p:XYZ,d:number,ink:Ink) {
    (this.entity.spheres??=[]).push({pose:pose(p),size:xyz([d,d,d]),...paint(ink)});
  }
  label(p:XYZ,text:string) {
    (this.entity.texts??=[]).push({pose:pose(p),text,font_size:12,billboard:true});
  }
  arrow(p:XYZ,east:number,north:number,width:number,ink:Ink) {
    const length=Math.hypot(east,north);
    if (!Number.isFinite(length) || length<.01) return;
    const head=Math.min(length*.42,width*5);
    (this.entity.arrows??=[]).push({pose:pose(p,[0,0,Math.atan2(north,east)]), shaft_length:length-head,
      shaft_diameter:head/5, head_length:head, head_diameter:head*.78,...paint(ink)});
  }
  surface(x:number,y:number,z:number,w:number,d:number,ink:Ink,opacity:number) {
    const a:XYZ=[x-w/2,y-d/2,z], b:XYZ=[x+w/2,y-d/2,z], c:XYZ=[x+w/2,y+d/2,z], e:XYZ=[x-w/2,y+d/2,z];
    this.faces([a,b,c,c,e,a],ink,opacity);
  }
}

// These landmarks are generated once per synthetic project, in its fixed home
// frame. They never follow the playhead or appear for imported telemetry.
function hangar(g:Drawing,x:number,y:number,s:number) {
  g.surface(x+s,y-s,.017,11*s,8*s,"lane",.16);
  g.box([x,y,2.1*s],[10*s,7*s,4.2*s],"vehicle",.55);
  g.box([x,y,4.35*s],[10.6*s,7.5*s,.3*s],"lane",.78);
  g.box([x,y-3.53*s,1.5*s],[6.4*s,.09*s,3*s],"joint",.78);
  for(const side of [-1,1]) g.box([x+side*5.03*s,y,2.6*s],[.1*s,5.8*s,.65*s],"vessel",.72);
}

// A continuous ring of rolling foothills surrounds the survey area. Winding
// faces upward keeps the relief visible in the back-face-culling 2D renderer.
function terrain(g:Drawing,cx:number,cy:number,s:number) {
  const levels=[0,.29,.67,1];
  const contours=levels.map(()=>[] as XYZ[]);
  const n=48;
  for(let i=0;i<n;i++) {
    const a=2*Math.PI*i/n;
    const h=18+6*Math.cos(7*a)+3*Math.sin(17*a)+4*Math.sin(4*a);
    for(const [j,t] of levels.entries()) {
      const r=1+.57*t+.055*Math.sin(5*a+2*t)+.034*Math.cos(15*a);
      contours[j].push([cx+70*s*r*Math.cos(a),cy+108*s*r*Math.sin(a),h*s*t*t]);
    }
  }
  const ground:XYZ[]=[];
  for(let i=0;i<n;i++)ground.push([cx,cy,-.1],contours[0][i],contours[0][(i+1)%n]);
  g.faces(ground,"vehicle",.085);
  for(let j=1;j<contours.length;j++) {
    const inner=contours[j-1], outer=contours[j];
    const sun:XYZ[]=[],shade:XYZ[]=[];
    for(let i=0;i<n;i++) {
      const k=(i+1)%n;
      const a=inner[i],b=outer[i],c=outer[k],d=inner[k];
      (b[2]>c[2]?shade:sun).push(a,b,c);
      (a[2]>d[2]?shade:sun).push(a,c,d);
    }
    g.faces(sun,"vehicle",.075+j*.018);
    g.faces(shade,"lane",.092+j*.032);
    g.line(outer,"lane",j===3?.32:.14,1);
  }
}

function airfield(id:string) {
  const g=new Drawing("nav:airfield");
  const plane=id==="fixed-wing", strip=id==="gust-flight";
  const s=plane?3:1, cx=strip?0:plane?120:36, cy=strip?52.5:0;
  terrain(g,cx,cy,s);
  if (plane) {
    g.surface(120,0,.02,25,188,"lane",.36);
    for (const x of [109,131]) g.line([[x,-93,.1],[x,93,.1]],"joint",.88);
    for(let y=-80;y<=80;y+=16) g.surface(120,y,.08,1.2,7,"lane",.95);
    for(const y of [-88,88]) for(let x=112;x<=128;x+=3.2) g.surface(x,y,.08,1.7,8,"lane",.95);
  } else {
    // Landing pad and surveyed plots, with a break through the middle.
    const pad=strip?0:-.1;
    g.surface(0,0,pad,12,12,"lane",.21);
    g.line(ring([0,0,pad+.01],4.8),"lane",.9,1);
    g.line([[-1.5,-2,pad],[-1.5,2,pad],[1.5,-2,pad],[1.5,2,pad],[-1.5,0,pad],[1.5,0,pad]],"lane",1,2);
    for (const side of [-1,1]) for(let i=0;i<5;i++){
      const x=cx+side*13,y=cy+(i-2)*23;
      g.surface(x,y,0,21,20,"lane",i%2?.07:.1);
      for(let k=-6;k<=6;k+=4)g.line([[x-10,y+k,.01],[x+10,y+k,.01]],"lane",.17);
    }
  }
  for(const side of [-1,1]){
    const x=cx+side*30*s;
    g.surface(x,cy,.012,4*s,180*s,"lane",.23);
    for(let i=-8;i<=8;i++)g.line([[x,cy+i*10*s,.04],[x,cy+(i*10+4)*s,.04]],"lane",.72);
    for(const i of [-1,0,1]) {
      const y=cy+(i*39+side*9)*s;
      hangar(g,cx+side*42*s,y,s);
      hangar(g,cx+side*42*s,y+11*s,s*.82);
    }
  }
  return g.entity;
}

function harbor(id:string) {
  const g=new Drawing("nav:harbor");
  const shoal=id==="shoal", ais=id==="harbor-ais";
  const west=ais?-66:-27, east=ais?58:shoal?27:48;
  const mid=shoal?46:75, length=2*mid+100;
  g.surface((west+east)/2,mid,0,east-west,length,"vessel",.16);
  const glints:XYZ[]=[];
  for(let y=-43;y<length-50;y+=5) {
    for(let x=west+4;x<east-4;x+=13) {
      const a=x+3*Math.cos(y*.32+x), b=y+1.6*Math.sin(x*.26+y);
      glints.push([a-1.1,b,.012],[a+.4,b+.24,.012],[a+.4,b+.24,.012],[a+2,b+.1,.012]);
    }
  }
  g.line(glints,"vessel",.3,2);
  for(const side of [-1,1]) {
    const bank=side<0?west:east;
    g.box([bank+side*8,mid,.16],[16,length,1.4],"vehicle",.55);
    g.box([bank,mid,.51],[.65,length,1.1],"lane",.85);
    for(let i=-1;i<=4;i++) {
      const y=i*40+side*7;
      if (y>length-50) break;
      hangar(g,bank+side*8,y+4,1);
      g.box([bank-side*4,y,.58],[8,3,.35],"lane",.85);
      for(const dy of [-1.25,1.25]) g.box([bank-side*7.6,y+dy,.46],[.3,.3,1.8],"joint");
      const x=(id==="usv"?Math.max(0,Math.min(24,(y-50)*.4)):0)+side*(ais?16:10);
      g.box([x,y,.18],[.8,.8,.5],"joint");
      g.box([x,y,.8],[.36,.36,1.2],side<0?"goal":"ego");
      g.dot([x,y,1.43],.5,side<0?"goal":"ego");
    }
  }
  return g.entity;
}

const sites=new Map<string,SceneEntity>();
export function landmarks(id:string,marine:boolean) {
  let site=sites.get(id);
  if(!site) {
    site=marine?harbor(id):airfield(id);
    sites.set(id,site);
  }
  return site;
}
