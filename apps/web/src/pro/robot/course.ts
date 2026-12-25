import type { Vec } from "./analysis";

const {min,max,PI,sin,cos}=Math;
const ease=(x:number)=>{const u=min(1,max(0,x));return u*u*(3-2*u);};

export function bodySite([x,y,z]:Vec,[roll,pitch,yaw]:Vec) {
  const sr=sin(roll),cr=cos(roll),sp=sin(pitch),cp=cos(pitch),sy=sin(yaw),cy=cos(yaw);
  return (dx:number,dy:number,dz:number):Vec=>{
    const side=dy*cr-dz*sr,vertical=dy*sr+dz*cr,forward=dx*cp+vertical*sp;
    return [x+forward*cy-side*sy,y+forward*sy+side*cy,z+vertical*cp-dx*sp];
  };
}

// Preintegrate the demonstration's odometry and shaft encoders once at the
// source sample rate. No renderer clock, mutable replay state or user data.
type Track={ground:Vec; yaw:number; pitch:number; turn:number; left:number; right:number};
const route:Track[]=[];
const radius=.086;
export function crawler(t:number):Track {
  const tick=max(0,min(1400,Math.round(t*100)));
  for(let i=route.length;i<=tick;i++) {
    const time=i/100,prev=route[i-1];
    const yaw=1.2*ease((time-10.85)/2.5);
    const pitch=-.23*ease((time-1.6)/.8)*(1-ease((time-7)/.9));
    const turn=ease((time-10.85)/.55)*(1-ease((time-12.8)/.55));
    if(i<=160) {
      route.push({ground:[0,0,0],yaw,pitch,turn,left:0,right:0});
      continue;
    }
    const y=(prev.yaw+yaw)/2,p=(prev.pitch+pitch)/2,d=.0051;
    const ground:Vec=[prev.ground[0]+d*cos(y)*cos(p),prev.ground[1]+d*sin(y)*cos(p),prev.ground[2]-d*sin(p)];
    const omega=(u:number)=>(.51+.21*u)*(1+.28*u)/radius;
    const left=prev.left+(.51-.105*(prev.turn+turn))*.01/radius;
    const right=prev.right+(omega(prev.turn)+omega(turn))*.005;
    route.push({ground,yaw,pitch,turn,left,right});
  }
  return route[tick];
}

export function wheelAngle(t:number,side:number) {
  const elapsed=min(28,max(1.6,t))-1.6;
  const integral=(a:number)=>{
    const u=min(1,max(0,(t-a)/.45));
    return .45*u**3*(1-u*.5)+max(0,t-a-.45);
  };
  const assist=side<0?.28*(integral(11.55)-integral(12.4)):0;
  return (.7*(elapsed+assist)/.074)%(2*PI);
}
