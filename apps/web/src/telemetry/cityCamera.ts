/**
 * Colour sensor for the synthetic street. Draw in base_link metres through
 * the same pinhole as the detection overlays. The image content is independent
 * of viewer themes, selection, playback order and display resolution.
 */
import {cameraPoint, type CityCamera} from "./cityRig.ts";
import {activeStreetActor, streetActors, streetState, type StreetActor} from "./lidarCity.ts";

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Point = [number, number, number];
type Paint = string | CanvasGradient;
const tau = Math.PI * 2;
const near = .12;
const white = "#f8f5e5";
const shadow = "rgba(22,48,78,.24)";

class View {
  ctx:Context;
  cam:CityCamera;
  horizon:number;
  constructor(ctx:Context, camera:CityCamera) {
    this.ctx=ctx;
    this.cam=camera;
    this.horizon=camera.height/2-camera.focal*Math.tan(camera.pitch);
  }

  // Projection in homogeneous screen coordinates for clipping faces which
  // intersect the near plane (especially the road and the passing bus).
  vertex(x:number,y:number,z:number):Point {
    const c=this.cam;
    const [u,v,d]=cameraPoint(c,x,y,z);
    return [u*c.focal+c.width/2*d,v*c.focal+c.height/2*d,d];
  }
  visible(x:number,y:number,z:number,r:number) {
    const [u,v,d]=this.vertex(x,y,z);
    const {width,height,focal}=this.cam;
    const margin=r*(focal+width/2);
    return d+r>near && u > -margin && v > -margin && u < width*d+margin && v < height*d+margin;
  }
  face(paint:Paint, ...points:Point[]) {
    const ctx=this.ctx;
    const {width,height}=this.cam;
    let outside=31;
    for(const p of points) {
      const [u,v,d]=p;
      outside &= (d<near?1:0)|(u<0?2:0)|(v<0?4:0)|(u>width*d?8:0)|(v>height*d?16:0);
    }
    if(outside) return;
    ctx.beginPath();
    let prev=points[points.length-1];
    for(const p of points) {
      if((prev[2]<near)!==(p[2]<near)) {
        const t=(near-prev[2])/(p[2]-prev[2]);
        ctx.lineTo((prev[0]+(p[0]-prev[0])*t)/near,(prev[1]+(p[1]-prev[1])*t)/near);
      }
      if(p[2]>=near) ctx.lineTo(p[0]/p[2],p[1]/p[2]);
      prev=p;
    }
    ctx.closePath();
    ctx.fillStyle=paint;
    ctx.fill();
  }
  ground(paint:Paint, x1:number,x2:number,y1:number,y2:number,z=0) {
    this.face(paint,this.vertex(x1,y1,z),this.vertex(x2,y1,z),this.vertex(x2,y2,z),this.vertex(x1,y2,z));
  }
  wall(paint:Paint, x1:number,x2:number,y:number,z1:number,z2:number) {
    this.face(paint,this.vertex(x1,y,z1),this.vertex(x2,y,z1),this.vertex(x2,y,z2),this.vertex(x1,y,z2));
  }
  gradient(start:number,end:number,...colors:string[]) {
    const g=this.ctx.createLinearGradient(0,start,0,end);
    colors.forEach((c,i)=>g.addColorStop(i/(colors.length-1),c));
    return g;
  }
  // Round details on people and foliage, scaled in physical units.
  ellipse(col:string,p:Point,rx:number,ry:number) {
    if(p[2]<near) return;
    const k=this.cam.focal/p[2];
    this.ctx.fillStyle=col;
    this.ctx.beginPath();
    this.ctx.ellipse(p[0]/p[2],p[1]/p[2],rx*k,ry*k,0,0,tau);
    this.ctx.fill();
  }
  stroke(col:string,width:number,...pts:Point[]) {
    if(pts.some(p=>p[2]<near))return;
    const ctx=this.ctx;
    ctx.beginPath();
    for(const [x,y,d] of pts) ctx.lineTo(x/d,y/d);
    ctx.strokeStyle=col;
    ctx.lineWidth=width*this.cam.focal/pts[0][2];
    ctx.stroke();
  }
}

function backdrop(view:View) {
  const {ctx,horizon:h,cam:{width:w,height}}=view;
  ctx.fillStyle=view.gradient(0,h,"#76bbe8","#bce2f4","#fff4df");
  ctx.fillRect(0,0,w,height);
  // Bright haze, distant office towers and cloud banks.
  for(let i=0;i<4;i++) {
    const x=w*(.16+i*.24), y=h*(.24+((i*5)%7)*.05);
    ctx.fillStyle="rgba(255,255,255,.58)";
    ctx.beginPath();
    for(let j=-3;j<=3;j++) {
      const cx=x+j*w*.022;
      ctx.moveTo(cx,y);
      ctx.ellipse(cx,y,w*.041,h*(.029+.015*((i+j+5)%4)),0,Math.PI,tau);
    }
    ctx.fill();
  }
  for(let i=0;i<30;i++) {
    const x=i*w/30, size=h*(.08+.028*((i*11+3)%9));
    ctx.fillStyle=i%2?"#b4ccda":"#c3d4df";
    ctx.fillRect(x,h-size,w*.039,size+1);
    ctx.fillStyle="#dbe4e8";
    ctx.fillRect(x,h-size,w*.008,size);
  }
  ctx.fillStyle=view.gradient(h,height,"#a4acb3","#6e7987","#515965");
  ctx.fillRect(0,h,w,height-h);
}

function road(v:View,origin:number,crossing:number) {
  const lo=-114, hi=114;
  for(const side of [-1,1]) {
    const edge=1.8+side*7.2;
    const divider=1.8+side*.125;
    const lane=1.8+side*3.6;
    const stop=crossing+side*4;
    // Both directions share the same world-space marking positions.
    const stripe=(a:number,b:number,y:number,r:number,c:string)=>v.ground(c,a,b,y-r,y+r,.028);
    stripe(lo,Math.max(lo,crossing-4),divider,.075,"#ffcb4a");
    stripe(Math.min(hi,crossing+4),hi,divider,.075,"#ffcb4a");
    stripe(stop-.2,stop+.2,lane,3.5,white);
    for(let x=-108-origin%6;x<108;x+=6) {
      if (Math.abs(x-crossing)>5) stripe(x-1.5,x+1.5,lane,.095,white);
    }
    // Poured concrete gutter and storm drains interrupt the curb.
    v.ground("#505d6e",lo,hi,edge,edge-side*.16,.019);
    for(let k=-4;k<=4;k++) {
      const x=k*9-origin%9;
      v.ground("#3c4653",x,x+.62,edge-side*.265,edge-side*.54,.024);
    }
    stripe(lo,hi,edge-side*.19,.067,white);
    v.ground("#b9bab6",lo,hi,edge,edge+side*10,.17);
    v.wall("#727988",lo,hi,edge,0,.17);
    v.ground("#eee6d4",lo,hi,edge,edge+side*.25,.18);
    for(let j=1;j<4;j++){
      const y=edge+side*(.18+j*1.5);
      v.ground("#8e959c",lo,hi,y,y+.023,.177);
    }
    for(let x=-50-origin%2;x<50;x+=2) {
      v.ground("#9b9fa0",x,x+.022,edge,edge+side*6,.178);
    }
    if(side===1) v.ground("rgba(40,65,102,.19)",lo,hi,edge+side*10,edge-.32,.19);
  }
  const step=tau/7.6;
  for(let y=-6*step;y<9;y+=step) v.ground(white,crossing-1.9,crossing+1.9,y-.219,y+.219,.025);
}

// Four shop bays per block. Align their columns, setbacks, awnings and
// storeys to the same facade grid sampled by the LiDAR survey.
const facades = ["#e0cfb9","#c5d0d5","#ebdcc5","#b3c3d2","#d5b296","#eadfce"];
const canopies = ["#287f82","#c47d4e","#365980","#bb5742","#376e8c","#42817b"];
function building(v:View,start:number,side:number,block:number) {
  const edge=side*7.2+1.8;
  const y=edge+side*(5.1+Math.abs(block%3)*.46);
  const floors=2+Math.abs((block*7+side)%4);
  const h=floors*3+3.4, end=start+12.95;
  const variant=(block+side+30)%facades.length;
  const facade=facades[variant];
  const faceX=v.cam.x<start?start:end;
  const far=Math.abs(start+6.5-v.cam.x)>38;
  v.face("#8897a9",v.vertex(faceX,y,0),v.vertex(faceX,y+side*8,0),
    v.vertex(faceX,y+side*8,h),v.vertex(faceX,y,h));
  v.wall(facade,start,end,y,.14,h);
  v.wall("#fff6dd",start-.04,end+.04,y-side*.11,h-.14,h+.12);
  const pane=v.gradient(0,v.cam.height*.52,"#98c2d7","#6186a1","#36536d");
  for(let l=1;l<=floors;l++) {
    const z=3*l+.66;
    v.wall("#8e959c",start,end,y-side*.05,z+1.94,z+2.08);
    for(let bay=0;bay<4;bay++) {
      const left=start+bay*3.22+.45;
      v.wall(pane,left,left+2.24,y,z,z+1.94);
      if(far)continue;
      v.wall("#3b536d",left,left+2.24,y,z+1.76,z+1.94);
      v.wall("#cfdbdf",left+1.06,left+1.14,y-side*.06,z,z+1.9);
      v.wall("#fff4dc",left-.11,left+2.35,y-side*.11,z-.12,z+.015);
      if((l+bay+variant)%3===0) v.wall("#c8c3b0",left+.04,left+1.06,y,z+.8,z+1.78);
    }
  }
  v.wall("#34475d",start,end,y,.2,3.16);
  v.wall("#657682",start,end,y,.18,.47);
  for(let i=0;i<4;i++) {
    const a=start+i*3.22;
    v.wall("#d3cec5",a,a+.3,y-side*.16,.17,h-.15);
    if(far)continue;
    const door=(i+variant)%3===0;
    v.wall(door?"#314458":"#446176",a+.32,a+3.18,y,.5,2.76);
    v.face("#ffffff21",v.vertex(a+.34,y,2.35),v.vertex(a+3.16,y,2.35),
      v.vertex(a+1.77,y,.98),v.vertex(a+.34,y,.98));
    v.wall("#25394f",a+1.64,a+1.73,y,.5,2.78);
    if(door) {
      v.wall("#72909c",a+.33,a+3.16,y,.24,.36);
      v.wall("#d6d8ca",a+1.51,a+1.56,y,.94,1.39);
      v.wall("#d6d8ca",a+1.83,a+1.88,y,.94,1.39);
      v.wall("#f4d6a7",a+.58,a+1.22,y,1.61,1.91);
    } else {
      const h=.9+((variant+i)%4)*.15;
      v.wall(variant%2?"#a4c8bb":"#f6b66a",a+.58,a+1.39,y,.65,h);
      v.wall("#d8bba0",a+2.08,a+2.86,y,.65,1.62);
      v.wall("#946f5e",a+.32,a+3.16,y,.54,.7);
      v.wall("#f4d6a7",a+.82,a+2.64,y,2.16,2.23);
    }
  }
  const front=y-side*1.22;
  v.face("#525d6c",v.vertex(start,y,3.23),v.vertex(end,y,3.23),v.vertex(end,front,2.88),v.vertex(start,front,2.88));
  v.wall(canopies[variant],start,end,front,2.59,2.91);
  v.wall("#ffedca",start,end,front,2.59,2.64);
  if(!far && variant%2===0) {
    for(let i=0;i<16;i++)v.wall("#ffffff42",start+i*.81,start+i*.81+.35,front,2.64,2.91);
  }
}

function lamp(v:View,x:number,y:number,side:number) {
  const p=(w:number,h:number)=>v.vertex(x,y-side*w,h);
  v.stroke("#3a5266",.134,p(0,.17),p(0,5.4),p(.18,5.7),p(.65,5.92),p(2.1,5.97));
  v.stroke("#9eb0bc",.052,p(0,.17),p(0,5.4),p(.18,5.7),p(.65,5.92),p(2.1,5.97));
  v.stroke("#364b62",.23,p(0,.17),p(0,.57));
  v.stroke("#354658",.21,p(1.54,5.96),p(2.14,5.96));
  v.stroke("#fff3c2",.085,p(1.54,5.85),p(2.14,5.85));
}

function tree(v:View,x:number,y:number,block:number) {
  const p=(dx:number,z:number)=>v.vertex(x+dx,y,z);
  v.stroke("#5c4942",.26,p(0,.17),p(0,3.45));
  for(const side of [-1,1])v.stroke("#664e3f",.123,p(0,2.1),p(side*.62,3.1));
  const leaves=["#216762","#328266","#549458","#74a656","#a1be59"];
  for(let j=0;j<12;j++) {
    const a=j*2.4, r=1-j/14;
    const center=v.vertex(x+Math.cos(a)*r,y+Math.sin(a)*r,3.42+j*.15);
    const shade=(j+block+24)%3;
    v.ellipse(leaves[shade],center,.84,.83);
    v.ellipse(leaves[shade+2],[center[0]-.16*v.cam.focal,center[1]-.26*v.cam.focal,center[2]],.64,.56);
  }
}

function pedestrian(v:View,actor:StreetActor) {
  const {x,y,yaw,height,z,walking,phase}=actor;
  const c=Math.cos(yaw),s=Math.sin(yaw);
  const p=(a:number,b:number,h:number)=>v.vertex(x+c*a-s*b,y+s*a+c*b,z-height/2+h);
  const stride=walking ? .29*Math.sin(phase) : 0;
  const jacket=actor.id==="crosswalk"?"#ed772e":actor.id==="walker-left"?"#385295":"#478880";
  for (const side of [-1,1]) {
    const foot=side*stride;
    v.stroke("#1e344d",.108,p(foot-.03,side*.107,.06),p(foot+.13,side*.107,.06));
    v.stroke("#33455d",.144,p(0,side*.1,.83),p(foot*.53+.05,side*.108,.43),p(foot,side*.107,.12));
  }
  const arm=(side:number)=>{
    v.stroke("#00000025",.143,p(0,side*.145,1.31),p(-side*stride*.47,side*.22,1.06),p(-side*stride,side*.2,.9));
    v.stroke(jacket,.114,p(0,side*.145,1.34),p(-side*stride*.47,side*.22,1.06),p(-side*stride,side*.2,.9));
    v.ellipse("#bd7859",p(-side*stride,side*.2,.848),.061,.076);
  };
  const side=(v.cam.y-y)*c-(v.cam.x-x)*s>0?1:-1;
  arm(-side);
  v.stroke(jacket,.32,p(0,0,.88),p(0,0,1.28));
  v.stroke("#293242",.11,p(-.13,0,.97),p(-.13,0,1.31));
  arm(side);
  v.ellipse("#d59672",p(.01,0,1.556),.117,.15);
  v.ellipse("#3b353b",p(-.015,0,1.638),.126,.082);
}

// Pair the sunlit shoulder and the shaded body colour for each fleet member.
const fleet:Record<string, [string,string]> = {
  lead:["#ee6944","#af3630"], following:["#89bcec","#38659d"],
  opposing:["#f4fbff","#b6c6d0"], taxi:["#ffd054","#d78931"],
  adjacent:["#6dbfce","#216583"], compact:["#e9eef2","#74869b"],
  sedan:["#f3613b","#b73125"], express:["#f7fbf2","#159486"],
  transit:["#e5efff","#3069b1"],
};

function vehicle(v:View,a:StreetActor) {
  const {x,y,length,width,height,yaw}=a;
  const bus=a.kind==="bus";
  const [top,body]=fleet[a.id]??["#f3f7fd","#7589a3"];
  const c=Math.cos(yaw),s=Math.sin(yaw), l=length/2, w=width/2;
  const p=(u:number,b:number,h:number)=>v.vertex(x+c*u-s*b,y+s*u+c*b,h);
  const dx=v.cam.x-x, dy=v.cam.y-y;
  const u=dx*c+dy*s, b=dy*c-dx*s;
  const side=b>0?1:-1;
  const dir=u>0?1:-1;
  const ySide=w*side, end=dir*l;
  const deck=bus?1.24:.94;
  const ink="#182d40", rubber="#212c37";
  const glass=v.gradient(0,v.cam.height*.78,"#b3ddeb","#385775","#182c45");
  const shoulder=p(0,ySide,deck), sill=p(0,ySide,.2);
  const coat=shoulder[2]>near && sill[2]>near ? v.gradient(shoulder[1]/shoulder[2],sill[1]/sill[2],top,body,body) : body;
  const sidePanel=(col:Paint,u0:number,u1:number,z0:number,z1:number)=>{
    v.face(col,p(u0,ySide,z0),p(u1,ySide,z0),p(u1,ySide,z1),p(u0,ySide,z1));
  };
  const cap=(col:Paint,b0:number,b1:number,z0:number,z1:number)=>{
    v.face(col,p(end,b0,z0),p(end,b1,z0),p(end,b1,z1),p(end,b0,z1));
  };
  // Body facets and cabin. Only paint the sides visible to this optical centre.
  if(Math.abs(b)>w) {
    sidePanel(coat,-l,l,.2,deck);
    sidePanel("#15213433",-l,l,.28,.415);
    sidePanel(ink,-l,l,.18,.27);
    sidePanel(top,-l,l,deck-.06,deck);
    sidePanel("#ffffff60",-l,l,deck-.049,deck-.033);
    if(bus) {
      sidePanel(top,-l,l,deck,height);
      sidePanel(ink,-l,l,1.22,2.73);
      sidePanel("#a6d8dd",-l,l,.49,.57);
      sidePanel("#f6efe3",-l,l,.57,.61);
      for(let j=0;j<6;j++) {
        const left=-l+length*j/6;
        sidePanel(glass,left+.09,left+length/6-.08,1.34,2.63);
        sidePanel("#7e9aac",left+.09,left+length/6-.08,2.31,2.34);
        v.face("#ffffff1a",p(left+.09,ySide,2.27),p(left+1.36,ySide,2.27),p(left+.09,ySide,1.45));
        sidePanel("#1724343d",left,left+.026,.61,1.21);
      }
    } else {
      const h=height-.035;
      const roof=side*(w-.21);
      v.face(top,p(-1.77,ySide,deck),p(-.91,roof,h),p(.62,roof,h),p(1.44,ySide,deck));
      v.face(glass,p(-1.62,ySide,deck+.02),p(-.87,roof,h-.06),p(.55,roof,h-.06),p(1.29,ySide,deck+.02));
      v.face("#bedce32e",p(-1.27,ySide,deck+.06),p(-.8,roof,h-.085),p(.43,roof,h-.085),p(.65,ySide,deck+.38));
      v.face(ink,p(-.28,ySide,deck),p(-.32,roof,h-.04),p(-.22,roof,h-.04),p(-.16,ySide,deck));
      sidePanel(ink,-.19,-.174,.28,deck);
      for(const h of [-1.22,-.07]) {
        sidePanel("#0c1a375e",h-.017,h+.233,.778,.838);
        sidePanel(top,h,h+.21,.795,.834);
      }
      sidePanel("#481e33",-l,-l+.28,.635,.848);
      sidePanel("#fe4547",-l,-l+.26,.74,.815);
      sidePanel("#d5eaf4",l-.305,l,.67,.832);
      sidePanel("#ffbd55",l-.306,l-.244,.69,.81);
      v.ellipse(ink,p(1.01,ySide,1.01),.137,.067);
      v.ellipse(top,p(1.01,ySide,1.033),.132,.05);
    }
    for(const axle of [-l*.63,l*.63]) {
      const wheel=(radius:number,col:string)=>{
        const pts:Point[]=[];
        for(let j=0;j<18;j++)pts.push(p(axle+Math.cos(tau*j/18)*radius,ySide,.35+Math.sin(tau*j/18)*radius));
        v.face(col,...pts);
      };
      wheel(.372,"#111d2b");
      wheel(.34,rubber);
      wheel(.229,"#bbc7d2");
      wheel(.203,"#49576a");
      if (Math.abs(u)<12) for(let i=0;i<6;i++) {
        const angle=tau*i/6;
        v.face("#c8d6dc",p(axle,ySide,.35),p(axle+Math.cos(angle)*.21,ySide,.35+Math.sin(angle)*.21),
          p(axle+Math.cos(angle+.44)*.21,ySide,.35+Math.sin(angle+.44)*.21));
      }
      wheel(.077,"#eaf2f7");
      wheel(.045,"#546276");
    }
  }

  if(!bus) {
    for(const d of [-1,1]) {
      const edge=d*1.605-.165, lip=d*.765-.145;
      const facing=(u-edge)*d*(height-.035-deck)+(v.cam.z-deck)*Math.abs(edge-lip)>0;
      if(!facing)continue;
      if(v.cam.z>deck)v.face(top,p(edge,-w,deck),p(d*l,-w,deck),p(d*l,w,deck),p(edge,w,deck));
      v.face(top,p(edge,-w,deck),p(lip,-w+.21,height-.035),p(lip,w-.21,height-.035),p(edge,w,deck));
      v.face(glass,p(edge,-w+.06,deck),p(lip,-w+.265,height-.1),p(lip,w-.265,height-.1),p(edge,w-.06,deck));
      v.face("#a3becd",p(lip,-.61,height-.1),p(lip,.61,height-.1),p(lip+.14*d,.61,height-.21));
    }
    if(v.cam.z>height-.035) v.face(top,p(-.91,-w+.21,height-.035),p(.62,-w+.21,height-.035),
      p(.62,w-.21,height-.035),p(-.91,w-.21,height-.035));
  }
  if(Math.abs(u)<=l) return;
  cap(coat,-w,w,.2,deck);
  cap(top,-w,w,deck-.24,deck);
  cap(rubber,-w,w,.2,.29);
  cap(ink,-w*.65,w*.65,.32,.48);
  if(bus) {
    cap(top,-w,w,deck,height);
    cap(ink,-w*.94,w*.94,deck,2.86);
    cap(glass,-w*.88,w*.88,deck+.11,2.58);
    cap("#ebae57",-.48,.48,2.67,2.735);
    cap("#71323c",-.72,.72,2.99,3.06);
  } else {
    cap(dir>0?ink:"#2b324a80",-.52,.52,.52,.74);
    if(dir>0) {
      cap("#a9bbc5",-.49,.49,.654,.681);
      cap("#92a8b8",-.45,.45,.545,.571);
    } else {
      cap("#8d2134",-.9,.9,.675,.751);
      cap("#fa5743",-.9,.9,.706,.738);
    }
    for(const s of [-1,1])cap(rubber,s*.63,s*.9,.04,.215);
  }
  for(const sign of [-1,1]) {
    const h=deck-.31;
    cap(ink,sign*.48,sign*(w-.035),h,h+.19);
    cap(dir>0?"#fffee4":"#ff3938",sign*.51,sign*(w-.06),h+.032,h+.154);
    cap("#ffe9a5",sign*(w-.12),sign*(w-.06),h+.055,h+.12);
  }
  cap("#f4f3d9",-.225,.225,.435,.559);
}

export function drawCityCamera(ctx:Context,index:number,camera:CityCamera):void {
  const v=new View(ctx,camera);
  const {distance_m:origin,crossing_x_m:crossing}=streetState(index);
  ctx.save();
  ctx.lineCap="round";
  ctx.lineJoin="round";
  backdrop(v);
  road(v,origin,crossing);

  const buildings:{start:number;side:number;block:number}[]=[];
  const queue:{depth:number;draw:()=>void}[]=[];
  const place=(x:number,y:number,draw:()=>void,extent=0)=>{
    const depth=cameraPoint(camera,x,y,1)[2]-extent;
    queue.push({depth,draw});
  };
  for(const side of [-1,1]) {
    const edge=side*7.2+1.8;
    for(let block=-8;block<=15;block++) {
      const start=block*14+side*3-origin;
      if (v.visible(start+6.5,edge+side*5.1,5,12)) buildings.push({start,side,block});
      const lampX=start+2, lampY=edge+side*.55;
      if(v.visible(lampX,lampY,3,3.6)) place(lampX,lampY,()=>lamp(v,lampX,lampY,side));
      const x=start+10.6, y=edge+side*1.65;
      if(Math.abs(x-crossing)>3 && v.visible(x,y,3,3.8)) {
        v.ellipse(shadow,v.vertex(x+.29,y-.72,.2),1.74,.28);
        place(x,y,()=>tree(v,x,y,block));
      }
    }
  }
  buildings.sort((a,b)=>Math.abs(b.start+6.5-camera.x)-Math.abs(a.start+6.5-camera.x));
  for(const b of buildings) building(v,b.start,b.side,b.block);
  for(const actor of streetActors(index)) {
    const {x,y,z,kind,width,length,height}=actor;
    if(actor.id==="ego" || !activeStreetActor(actor) || !v.visible(x,y,z,length*.68+1))continue;
    if(kind==="pedestrian") {
      v.ellipse(shadow,v.vertex(x,y,z-height/2),.37,.079);
      place(x,y,()=>pedestrian(v,actor));
    } else {
      v.ground(shadow,x-length*.5,x+length*.5+.28,y-width*.5-.32,y+width*.5,.045);
      v.ground("rgba(10,20,32,.48)",x-length*.49,x+length*.49,y-width*.49,y+width*.49,.05);
      // Sort by the nearest face, not the centre of a 9 m bus.
      const along=Math.abs(Math.cos(camera.yaw-actor.yaw));
      place(x,y,()=>vehicle(v,actor),(along*length+(1-along)*width)/2);
    }
  }
  queue.sort((a,b)=>b.depth-a.depth);
  for(const item of queue)item.draw();
  ctx.restore();
}
