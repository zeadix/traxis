/** World-fixed marks and routes carried by the synthetic driving projects.
 * The same metric poses are exposed in vehicle coordinates on /vehicle/adas. */
import {list, number, obj, vec, type Vec} from "../pro/robot/analysis.ts";
import {accent, box, bright, contact, dark, highlight, path, pose, segment, steel, up, ball} from "./robotWorldPrimitives.ts";
import type {SpatialWorld} from "./spatial.ts";
import type {DeviceSample} from "./device.ts";

export function drivingWorld({value:d,ns}:DeviceSample,p:Vec):SpatialWorld["layers"] {
  const parking=d.deviceType==="apa"||d.deviceType==="havp";
  const cubes=[],lines=[],texts=[],cylinders=[],spheres=[];
  const x=p[0];
  const asphalt={...steel,a:.24};
  if(parking){
    cubes.push(box([0,-3,-.03],[49,12,.06],asphalt),box([0,-8.88,.12],[39,.16,.24],steel));
    for(const raw of list(d.parking_bays).slice(0,6)){
      const b=obj(raw);
      const cx=number(b.x),cy=number(b.y);
      if(cx==null||cy==null||typeof b.id!=="string")continue;
      const chosen=b.id===d.target_slot_id;
      const paint=chosen?highlight:b.available?contact:bright;
      const corners:Vec[]=[[cx-1.47,cy-2.8,.05],[cx+1.47,cy-2.8,.05],[cx+1.47,cy+2.8,.05],[cx-1.47,cy+2.8,.05]];
      lines.push(path(corners,paint,true,chosen?"goal":"lane"));
      if(b.available)cubes.push(box([cx,cy,.019],[2.82,5.48,.025],{...paint,a:chosen?.36:.12}));
      texts.push({pose:pose([cx,cy-2.85,1.6]),text:b.id,font_size:12,color:paint});
      for(const s of [-1,1])cubes.push(box([cx+s*.7,cy-2.22,.063],[.55,.18,.126],bright));
    }
    for(let i=-3;i<=2;i++){
      cubes.push(box([i*6,2.98,.9],[.38,.38,1.8],dark),box([i*6,2.98,1.35],[.39,.39,.21],highlight));
    }
  }else{
    const crosswalk=number(d.crosswalk_m);
    const [from,to]=list(d.marking_gap_m).map(number);
    const segmentX=9*Math.floor(x/9);
    cubes.push(box([segmentX+18,0,-.03],[153,12,.06],asphalt));
    for(const side of [-1,1]) {
      cubes.push(box([segmentX+18,side*5.4,.02],[153,.12,.04],bright));
      for(let s=segmentX-45;s<=segmentX+81;s+=9){
        if(!(from!=null && to!=null && s>=from && s<=to))
          cubes.push(box([s,side*1.8,.025],[4.2,.13,.03],bright));
        const base:Vec=[s,side*5.88,0];
        cylinders.push(segment(base,up(base,.85),.092,steel));
        cubes.push(box(up(base,.72),[.12,.12,.2],highlight));
        if(s%27===0){
          const top=up(base,4.8),tip:Vec=[s,side*4.6,5.3];
          cylinders.push(segment(base,top,.13,dark),segment(top,tip,.1,dark));
          cubes.push(box(tip,[.27,.83,.1],bright));
        }
      }
      const rail=(z:number):Vec[]=>[[segmentX-45,side*5.88,z],[segmentX+81,side*5.88,z]];
      if(crosswalk==null)lines.push(path(rail(.54),steel),path(rail(.68),steel));
    }
    if(crosswalk!=null)for(let n=-7;n<=7;n++)
      cubes.push(box([crosswalk,n*.72,.04],[3.7,.38,.028],bright));
  }
  const person=vec(d.pedestrian_m);
  if(person) {
    const [px,py]=person;
    const step=.3*Math.sin(ns/1e9*5.7);
    const hip=up(person,.91),shoulder=up(person,1.38);
    spheres.push(ball(up(person,1.62),.3,highlight,"alert"));
    if(d.aeb_active)texts.push({pose:pose(up(person,2.13)),text:"AEB",font_size:13,color:highlight,sceneRole:"alert" as const});
    cylinders.push(segment(hip,shoulder,.39,highlight));
    for(const side of [-1,1]){
      cylinders.push(segment(hip,[px+side*.13,py+side*step,.065],.14,dark),
        segment(shoulder,[px+side*.26,py-side*step,.95],.12,highlight));
    }
  }
  const route=list(d.planned_m).slice(0,33).flatMap(point=>{
    const v=vec(point);
    return v?[v]:[];
  });
  const plan=route.length>1?[{id:"planned",lines:[path(route,highlight,false,"goal")],
    spheres:route.filter((_,i)=>i%4===0).map(v=>ball(v,.14,accent,"goal"))}]:[];
  return {environment:[{id:"lane",lines,cubes,cylinders,texts,spheres}],plan};
}
