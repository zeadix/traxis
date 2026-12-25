import {readFeet,readArms} from "./robot/analysis.ts";
import {normalize,targets} from "./nav/navigation.ts";
import type {Point} from "./types";

type Event={t:number;part:string;kind:"mode"|"grip"|"release"|"landing"|"nearest"};
// Report observed edges. A missing sample is never an implied swing or open jaw.
export function windowEvents(points:Point[],expiry=30) {
  const rows:Event[]=[];
  const nearest=new Map<string,Event & {range:number}>();
  let previous:Point|undefined;
  for(const point of points){
    const {t,data}=point;
    if(previous&&t>previous.t&&t-previous.t<=1){
      const old=new Map(readFeet(previous.data).map(f=>[f.id,f.contact]));
      for(const f of readFeet(data))if(old.get(f.id)===false&&f.contact===true)
        rows.push({t,kind:"landing",part:f.id});
      const grip=new Map(readArms(previous.data).map(a=>[a.id,a.grip]));
      for(const a of readArms(data))if(typeof a.grip==="boolean"&&grip.get(a.id)===!a.grip)
        rows.push({t,kind:a.grip?"grip":"release",part:String(a.id)});
      const mode=normalize(data).mode,last=normalize(previous.data).mode;
      if(mode!=null&&last!=null&&mode!==last&&["number","string"].includes(typeof mode))
        rows.push({t,kind:"mode",part:String(mode)});
    }
    if(data.targets)for(const ship of targets(normalize(data),expiry)){
      if(ship.range!=null && ship.range<(nearest.get(ship.id)?.range??Infinity))
        nearest.set(ship.id,{t,kind:"nearest",part:ship.id,range:ship.range});
    }
    previous=point;
  }
  return rows.concat([...nearest.values()]).sort((a,b)=>b.t-a.t).slice(0,60);
}
