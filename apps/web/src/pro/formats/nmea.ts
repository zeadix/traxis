import { Records, knots, lines, number, stamp, type Fields } from "./records.ts";

function dd(raw:string, direction:string, latitude:boolean) {
  const v=number(raw);
  if (v===undefined || v<0 || !(latitude ? /^[NS]$/ : /^[EW]$/).test(direction)) return;
  const degrees=Math.floor(v/100), minutes=v-100*degrees;
  const result=degrees+minutes/60;
  if (minutes < 60 && result <= (latitude ? 90 : 180)) return /[SW]/.test(direction) ? -result : result;
}

function speed(value:string, unit:string) {
  const v=number(value);
  if (v!==undefined && v>=0) return unit==="N" ? v*knots : unit==="K" ? v/3.6 : unit==="M" ? v : undefined;
}

function readSentence(kind:string, a:string[]):Fields | undefined {
  const n=(i:number)=>number(a[i]);
  const fix=(i:number)=>({lat:dd(a[i],a[i+1],true),lon:dd(a[i+2],a[i+3],false)});
  switch (kind) {
    case "RMC": return a[2]==="A" ? {...fix(3),groundspeed_mps:speed(a[7],"N"),cog_deg:n(8),date_utc:a[9]} : {valid:false};
    case "GLL": return a[6]==="A" ? fix(1) : {valid:false};
    case "GGA": return (n(6)??0)>0 ? {...fix(2),sats:n(7),fix_type:n(6),altitude_m:a[10]==="M" ? n(9) : undefined} : {valid:false};
    case "VTG": return a[9]==="N" ? {valid:false} : {cog_deg:a[2]==="T"?n(1):undefined,groundspeed_mps:speed(a[5],a[6])??speed(a[7],a[8])};
    case "HDT": return {heading_deg:a[2]==="T" ? n(1) : undefined};
    case "HDM": case "HDG": return {magnetic_heading_deg:n(1)};
    case "VHW": return {heading_deg:a[2]==="T"?n(1):undefined,magnetic_heading_deg:a[4]==="M"?n(3):undefined,stw_mps:speed(a[5],a[6])};
    case "RSA": return {rudder_deg:a[2]==="A"?n(1):undefined,port_rudder_deg:a[4]==="A"?n(3):undefined};
    case "DPT": return {depth_m:n(1),depth_ref:"transducer",depth_offset_m:n(2)};
    case "DBT": case "DBS": case "DBK":
      return {depth_m:a[4]==="M" ? n(3) : undefined,depth_ref:kind==="DBT"?"transducer":kind==="DBS"?"surface":"keel"};
    case "MWD": return {wind_from_deg:a[2]==="T"?n(1):undefined,wind_mps:speed(a[7],a[8])??speed(a[5],a[6])};
    case "MWV":
      if (a[5]!=="A") return {valid:false};
      return a[2]==="R" ? {apparent_wind_deg:n(1),apparent_wind_mps:speed(a[3],a[4])} :
        a[2]==="T" ? {relative_true_wind_deg:n(1),wind_mps:speed(a[3],a[4])} : undefined;
  }
}

interface Fragment { at:number; data:string; next:number; total:number }
function aisPacket(a:string[], line:number, pending:Map<string,Fragment>) {
  const total=Number(a[1]), index=Number(a[2]), pad=Number(a[6]);
  const id=a[0]+"."+a[3]+"."+a[4];
  if (a.length!==7 || !/^\d?$/.test(a[3]) || !/^[AB12]?$/.test(a[4]) ||
    !/^[1-9]$/.test(a[1]) || !/^[1-9]$/.test(a[2]) || index>total ||
    !/^[0-5]$/.test(a[6]) || (index!==total && pad) || !/^[0-W\x60-w]{1,82}$/.test(a[5])) return;
  const entry = index===1 ? {at:line,data:"",next:1,total} : pending.get(id);
  if (total!==1) pending.delete(id);
  if (!entry || entry.total!==total || entry.next!==index || line-entry.at>100) return;
  entry.data+=a[5];
  entry.next++;
  if (index<total) {
    pending.set(id,entry);
    return null;
  }
  // AIS armouring uses two disjoint ASCII ranges.
  let bits="";
  for (const c of entry.data) {
    const b=c.charCodeAt(0);
    bits+=(b-(b<96?48:56)).toString(2).padStart(6,"0");
  }
  bits=bits.slice(0,bits.length-pad);
  const field=(i:number,n:number)=>Number.parseInt(bits.slice(i,i+n),2);
  const signed=(i:number,n:number)=>field(i,n)-(bits[i]==="1"?2**n:0);
  const type=field(0,6), mmsi=field(8,30);
  if (!mmsi || mmsi>999999999) return;
  if (type===5 || (type===24 && field(38,2)===0)) {
    if (bits.length < (type===5 ? 424 : 160)) return;
    let name="";
    const from=type===5 ? 112 : 40;
    for (let i=from; i<from+120; i+=6) {
      const c=field(i,6);
      if (!c) break;
      name+=String.fromCharCode(c<32 ? c+64 : c);
    }
    return {type,mmsi,name:name.trim()};
  }
  if (![1,2,3,18,19].includes(type)) return {type,mmsi,unsupported:true};
  if (bits.length !== (type===19 ? 312 : 168)) return;
  const sh=type<4?0:-4;
  const lat=signed(89+sh,27)/600000, lon=signed(61+sh,28)/600000;
  const sog=field(50+sh,10), cog=field(116+sh,12), heading=field(128+sh,9);
  return {
    type,mmsi,lat:Math.abs(lat)<=90?lat:undefined,lon:Math.abs(lon)<=180?lon:undefined,
    groundspeed_mps:sog<1023?sog/10*knots:undefined,cog_deg:cog<3600?cog/10:undefined,
    heading_deg:heading<360?heading:undefined,
  };
}

function utc(s:string) {
  const time=/^(\d\d)(\d\d)(\d\d(?:\.\d{1,9})?)$/.exec(s);
  if (!time || Number(time[1])>23 || Number(time[2])>59 || Number(time[3])>=60) return;
  return BigInt(Number(time[1])*3600+Number(time[2])*60)*1_000_000_000n + stamp(time[3])!;
}

export function nmea(data:Uint8Array, records:Records) {
  const pending=new Map<string,Fragment>();
  const targets=new Map<number,{ns?:bigint; fields:Fields}>();
  const names=new Map<number,string>();
  let line=0, day=0n, lastTime=0n;
  const dayNs=86_400_000_000_000n;
  for (const s of lines(data)) {
    line++;
    const m=/^(?:(.+?)[\s,]+)?[!$]([ -~]{1,250})\*([a-f\d]{2})$/i.exec(s);
    if (!m) {records.report.skipped++; continue;}
    let checksum=0;
    for (const c of m[2]) checksum ^= c.charCodeAt(0);
    if (checksum!==parseInt(m[3],16)) {records.report.skipped++; continue;}
    const a=m[2].split(","), label=a[0];
    if (!/^[A-Z0-9]{5}$/.test(label)) {records.report.skipped++; continue;}
    const kind=label.slice(-3);
    const tag=m[1] ? stamp(m[1]) : undefined;
    if (m[1] && tag===undefined) {records.report.skipped++; continue;}
    const sentenceTime = kind==="GGA" || kind==="RMC" ? utc(a[1]) : kind==="GLL" ? utc(a[5]) : undefined;
    let ns=tag;
    if (ns===undefined && sentenceTime!==undefined && records.report.clock!=="capture") {
      if (sentenceTime+dayNs/2n<lastTime) day+=dayNs;
      lastTime=sentenceTime;
      ns=day+sentenceTime;
    }
    const clock=tag!==undefined ? "capture" : "utc_day";
    if (kind==="VDM" || kind==="VDO") {
      const packet=aisPacket(a,line,pending);
      if (packet===null) continue;
      if (!packet) {records.report.skipped++; continue;}
      if (packet.unsupported) {records.report.unsupported++; continue;}
      const {mmsi}=packet;
      if (kind==="VDO") {
        records.add("/vessel/ais/own","ais.Own",ns,clock,packet);
        continue;
      }
      if (packet.name) {
        if (names.size>=4096 && !names.has(mmsi)) names.delete(names.keys().next().value!);
        names.set(mmsi,packet.name);
        records.add("/vessel/ais/names","ais.Name",ns,clock,packet);
        continue;
      }
      const old=targets.get(mmsi);
      if (ns!==undefined && old?.ns!==undefined && ns<old.ns) {records.report.skipped++; continue;}
      if (targets.size>=256 && !old) targets.delete(targets.keys().next().value!);
      targets.delete(mmsi);
      targets.set(mmsi,{ns,fields:packet});
      const list=[];
      for (const [m,id] of targets) {
        const age=ns!==undefined && id.ns!==undefined ? Number(ns-id.ns)/1e9 : undefined;
        if (age!==undefined && (age<0 || age>300)) continue;
        list.push({...id.fields,name:names.get(m),age_s:age});
      }
      records.add("/vessel/ais/targets","ais.Targets",ns,clock,{targets:list});
    } else {
      const fields=readSentence(kind,a);
      if (!fields) {records.report.unsupported++;continue;}
      const hasData=Object.values(fields).some(v=>typeof v==="number" || typeof v==="boolean");
      if (!hasData || ("depth_m" in fields && !(typeof fields.depth_m==="number" && fields.depth_m>=0))) {
        records.report.skipped++;
        continue;
      }
      records.add("/vessel/nmea/"+label,"nmea."+kind,ns,clock,{...fields,sentence:s});
    }
  }
  records.report.skipped+=pending.size;
}
