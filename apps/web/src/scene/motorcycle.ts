import {bikeRadius, bikeWheelbase} from "../telemetry/model.ts";
import type {Vec} from "../pro/robot/analysis.ts";
import type {DeviceSample, DeviceShape} from "./device.ts";
import {accent, ball, box, bright, dark, highlight, segment, steel, xyz} from "./robotWorldPrimitives.ts";

const half = bikeWheelbase / 2;
const rubber = {r:.085,g:.11,b:.16,a:1};
const red = {r:1,g:.14,b:.08,a:1};

// An open tyre leaves the spokes, brake disc and opposite fork visible.
// Both rings wind outwards. The local forward axis is +X, the axle is +Y.
function tyre(center: Vec, yaw: number, width: number) {
  const points = [], indices = [];
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const sections=26, sides=6, wall=.044;
  for(let i=0;i<sections;i++) {
    const a=i*2*Math.PI/sections;
    for(let j=0;j<sides;j++) {
      const b=j*2*Math.PI/sides;
      const radius=bikeRadius-wall+wall*Math.cos(b);
      const x=radius*Math.cos(a), y=width*Math.sin(b);
      points.push(xyz([center[0]+x*c-y*s,x*s+y*c,center[2]+radius*Math.sin(a)]));
      const next=(i+1)%sections, k=(j+1)%sides;
      indices.push(i*sides+j, i*sides+k, next*sides+j, next*sides+j, i*sides+k, next*sides+k);
    }
  }
  return {points,indices,color:rubber};
}

export function motorcycle(now:DeviceSample, selected:string, phase:number[], steering:number):
    Pick<DeviceShape,"entity"|"picks"> {
  const braking = Number(now.value.brake_pct)>2;
  const cubes = [
    box([-.48,0,.72],[.58,.29,.122],accent,[0,.21,0],"ego"),
    box([-.31,0,.8],[.49,.31,.086],rubber,[0,.17,0]),
    box([-.737,0,.77],[.078,.245,.065],braking?red:{...red,r:.48}),
    box([.08,0,.77],[.46,.37,.23],accent,[0,-.21,0],"ego"),
    box([.08,0,.435],[.38,.34,.32],dark,[0,-.19,0]),
    box([.355,0,.69],[.16,.29,.32],steel,[0,-.32,0]),
    box([.6,0,.865],[.17,.28,.17],accent,[0,-.26,0],"ego"),
    box([.68,0,.89],[.04,.227,.075],bright,[0,-.26,0]),
    box([.545,0,1.026],[.032,.32,.226],dark,[0,-.45,0]),
  ];
  const cylinders = [
    segment([-.535,-.167,.38],[-.14,-.165,.31],.118,steel),
    segment([-.52,-.167,.377],[-.558,-.167,.388],.079,rubber),
    segment([0,-.206,.405],[0,.206,.405],.249,steel),
    segment([-.29,0,.71],[-.107,0,.358],.076,highlight),
    segment([.47,0,.94],[.47,0,1.02],.074,steel),
  ];
  const spheres=[ball([.123,0,.852],.329,accent,"ego")];
  const triangles = [], picks:DeviceShape["picks"]=[];
  // Rotate the complete steering assembly about the front wheel axis in plan.
  const c=Math.cos(steering), s=Math.sin(steering);
  const fork=(x:number,y:number,z:number):Vec=>[half+x*c-y*s,x*s+y*c,z];
  for(const side of [-1,1]) {
    const y=side*.135;
    const blink=now.value.turn===(side>0?"L":"R") && Math.floor(now.ns/400e6)%2===0;
    cylinders.push(
      segment([-half,side*.105,bikeRadius],[-.13,y,.36],.067,steel),
      segment([-.13,y,.36],[.39,y,.815],.066,bright),
      segment([-.13,y,.36],[-.43,y,.71],.053,dark),
      segment([-.17,y,.334],[-.17,side*.255,.334],.04,dark),
      segment(fork(0,side*.09,bikeRadius),fork(-.14,side*.09,.687),.048,bright),
      segment(fork(-.14,side*.09,.674),fork(-.255,side*.09,1.008),.066,highlight),
      segment(fork(-.255,0,1.008),fork(-.295,side*.31,1.029),.039,steel),
      segment(fork(-.295,side*.27,1.029),fork(-.32,side*.41,1.029),.058,rubber),
      segment(fork(-.245,side*.178,1.009),fork(-.178,side*.304,1.157),.021,steel));
    cubes.push(box(fork(-.178,side*.304,1.157),[.045,.116,.072],dark,[0,0,steering]));
    spheres.push(ball([-.711,y*1.31,.755],.056,blink?highlight:dark),
      ball(fork(-.121,y*1.38,.873),.049,blink?highlight:dark));
  }
  for(const [i,id] of ["front","rear"].entries()) {
    const center:Vec=[i===0?half:-half,0,bikeRadius];
    const at=i===0?fork:(x:number,y:number,z:number):Vec=>[-half+x,y,z];
    triangles.push(tyre(center,i===0?steering:0,i===0?.065:.09));
    cylinders.push(segment(at(0,-.113,bikeRadius),at(0,.113,bikeRadius),.115,selected===id?highlight:steel,
      selected===id?"selected":"joint"),segment(at(0,.022,bikeRadius),at(0,.036,bikeRadius),.282,steel));
    for(let k=0;k<7;k++){
      const angle=phase[i]+k*2*Math.PI/7;
      cylinders.push(segment(center,at(.238*Math.cos(angle),0,bikeRadius-.238*Math.sin(angle)),.023,
        selected===id?highlight:bright));
    }
    picks.push({id,center,radius:bikeRadius});
  }
  return {entity:{id:"motorcycle",cubes,cylinders,triangles,spheres},picks};
}
