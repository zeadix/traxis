import { Records, deg, lines, reject, stamp, type Fields } from "./records.ts";

interface Signal {
  name:string;
  mux?:number;
  bits:number[];
  little:boolean;
  signed:boolean;
  scale:number;
  offset:number;
  unit:string;
}
interface Message { name:string; size:number; signals:Signal[]; selector?:Signal }
const maxDictionary = 2*1024*1024;

// Integer BO_/SG_ with standard or extended CAN IDs and simple multiplexing.
// Motorola start bits identify the MSB and descend within each byte.
export function parseDbc(data: Uint8Array) {
  if (data.length > maxDictionary) reject("limit");
  const db = new Map<number,Message>();
  let current:Message|undefined;
  for (const line of lines(data)) {
    if (/^(SIG_VALTYPE_|SG_MUL_VAL_)\s/.test(line)) reject("unsupported");
    if (/^BO_\s/.test(line)) {
      const m = /^BO_\s+(\d+)\s+(\w+)\s*:\s*(\d+)\s+/.exec(line);
      if (!m) reject("dictionary");
      const id=Number(m[1]), size=Number(m[3]);
      if ((id > 0x7ff && (id < 0x80000000 || id > 0x9fffffff)) || size<1 || size>64 || db.has(id)) reject("dictionary");
      current={name:m[2],size,signals:[]};
      db.set(id,current);
    }
    if (!/^SG_\s/.test(line)) continue;
    const m=/^SG_\s+(\w+)(?:\s+(M|m\d+))?\s*:\s*(\d+)\|(\d+)@([01])([+-])\s*\(\s*([+.\deE-]+)\s*,\s*([+.\deE-]+)\s*\)\s*\[[^\]]+\]\s*"([^"]*)"/.exec(line);
    if (!m || !current) reject("dictionary");
    const [,name,mux,start,len,order,sign,gain,bias,unit]=m;
    const count=Number(len), little=order==="1";
    if (name==="__proto__" || current.signals.some(x=>x.name===name) || count>64 || !count ||
        !Number.isFinite(Number(gain)) || !Number.isFinite(Number(bias)) || current.signals.length>=512) reject("dictionary");
    const bits:number[]=[];
    for (let bit=Number(start); bits.length<count;) {
      if (bit>=current.size*8) reject("dictionary");
      bits.push(bit);
      bit+=little ? 1 : bit%8===0 ? 15 : -1;
    }
    const signal={name,bits,little,signed:sign==="-",scale:Number(gain),offset:Number(bias),unit,
      mux:mux?.startsWith("m") ? Number(mux.slice(1)) : undefined};
    if (mux==="M") {
      if (current.selector) reject("dictionary");
      current.selector=signal;
    }
    current.signals.push(signal);
  }
  if (!db.size) reject("dictionary");
  for (const m of db.values()) if (!m.selector && m.signals.some(x=>x.mux!==undefined)) reject("dictionary");
  return db;
}

function raw(s:Signal,data:Uint8Array) {
  let value=0n;
  for (const [i,b] of s.bits.entries()) {
    const bit=(data[b>>3]>>(b&7))&1;
    if (bit) value |= 1n<<BigInt(s.little ? i : s.bits.length-1-i);
  }
  return s.signed ? BigInt.asIntN(s.bits.length,value) : value;
}

export function decodeDbc(m:Message, data:Uint8Array) {
  if (data.length!==m.size) reject("dictionary");
  const selected=m.selector ? Number(raw(m.selector,data)) : undefined;
  const signals:Fields=Object.create(null), units:Fields=Object.create(null);
  for (const s of m.signals) {
    if (s.mux!==undefined && s.mux!==selected) continue;
    const x=raw(s,data);
    if (!Number.isSafeInteger(Number(x))) {
      // An exact string preserves integral counters that don't fit in a JS number.
      signals[s.name]=s.scale===1 && s.offset===0 ? x.toString() : undefined;
    } else signals[s.name]=Number(x)*s.scale+s.offset;
    if (s.unit) units[s.name]=s.unit;
  }
  return {signals,units};
}

interface Frame { ns:bigint; bus:string; id:number; extended:boolean; data:Uint8Array }
function candump(line:string):Frame|undefined {
  const parts=/^\((\d+(?:\.\d+)?)\)\s+([a-zA-Z0-9_.-]{1,32})\s+([a-fA-F0-9]{3}|[a-fA-F0-9]{8})#(#[\da-fA-F])?((?:[\da-fA-F]{2}){0,64})$/.exec(line);
  if (!parts) return;
  const [,time,bus,hex,fd,bytes]=parts;
  const ns=stamp(time), id=parseInt(hex,16), extended=hex.length===8;
  if (ns===undefined || id>(extended?0x1fffffff:0x7ff) || (!fd&&bytes.length>16)) return;
  return {ns,bus,id,extended,data:Uint8Array.from(bytes.match(/../g)??[],x=>parseInt(x,16))};
}

export function can(data: Uint8Array, dictionary:Uint8Array|undefined, out:Records) {
  const db=dictionary ? parseDbc(dictionary) : undefined;
  let matches=0;
  for (const line of lines(data)) {
    const frame=candump(line);
    if (!frame) {out.report.skipped++;continue;}
    const {id,extended,bus,data:bytes,ns}=frame;
    const def=db?.get(id+(extended?0x80000000:0));
    const fields={id,extended,data:[...bytes],dlc:bytes.length};
    if (def && def.size===bytes.length) {
      matches++;
      out.add("/"+bus+"/dbc/"+def.name+"_"+id,"dbc."+def.name,ns,"capture",{...fields,...decodeDbc(def,bytes)});
    } else {
      if (db) out.report.unsupported++;
      out.add("/"+bus+"/rx","can.Frame",ns,"capture",fields);
    }
  }
  if (db && !matches) reject("dictionary");
}

// Public PGN descriptions: https://canboat.github.io/canboat/canboat.html
function pgnFields(pgn:number, bytes:Uint8Array):Fields|undefined {
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u=(off:number,k:number)=>v.getUint16(off,true)<65533?v.getUint16(off,true)*k:undefined;
  const i=(off:number,k:number)=>v.getInt16(off,true)<32765?v.getInt16(off,true)*k:undefined;
  const a=deg*.0001;
  const pos=(value:number,max:number)=>Math.abs(value)<=max ? value : undefined;
  switch(pgn) {
    case 127245: return {instance:bytes[0],target_rudder_deg:i(2,a),rudder_deg:i(4,a)};
    case 127250: {
      const ref=bytes[7]&3;
      return {reference:ref,heading_deg:ref===0?u(1,a):undefined,magnetic_heading_deg:ref===1?u(1,a):undefined};
    }
    case 127488: return {instance:bytes[0],rpm:u(1,.25)};
    case 127508: return {instance:bytes[0],voltage_v:i(1,.01),current_a:i(3,.1),temperature_k:u(5,.01)};
    case 128259: return {stw_mps:u(1,.01),groundspeed_mps:u(3,.01)};
    case 128267: return {depth_m:v.getUint32(1,true)<0xfffffffd?v.getUint32(1,true)/100:undefined,
      depth_ref:"transducer",depth_offset_m:i(5,.001)};
    case 129025: return {lat:pos(v.getInt32(0,true)/1e7,90),lon:pos(v.getInt32(4,true)/1e7,180)};
    case 129026: return {cog_deg:(bytes[1]&3)===0?u(2,a):undefined,groundspeed_mps:u(4,.01),reference:bytes[1]&3};
    case 129029: {
      const fix=bytes[31]>>4;
      return {fix_type:fix,sats:bytes[33]<253?bytes[33]:undefined,...(fix>0 && fix<9 ? {
        lat:pos(Number(v.getBigInt64(7,true))*1e-16,90),lon:pos(Number(v.getBigInt64(15,true))*1e-16,180),
      } : {})};
    }
    case 130306: {
      const ref=bytes[5]&7;
      return {reference:ref,...(ref===0 ? {wind_mps:u(1,.01),wind_from_deg:u(3,a)}
        : ref===2 ? {apparent_wind_mps:u(1,.01),apparent_wind_deg:u(3,a)} : {})};
    }
  }
}

interface Packet { src:number; pgn:number; ns:bigint; bus:string; data:Uint8Array }
function n2kLine(line:string):Packet|undefined {
  if (line.startsWith("(")) {
    const f=candump(line);
    if (!f || !f.extended || f.data.length!==8) return;
    return {bus:f.bus,src:f.id&255,pgn:(f.id>>8)&0x3ffff,data:f.data,ns:f.ns};
  }
  const a=line.split(","), ns=stamp(a[0]);
  const pgn=Number(a[2]),src=Number(a[3]),len=Number(a[5]);
  if (ns===undefined || len<1 || len>223 || len!==a.length-6 || !Number.isInteger(pgn) || pgn<0 || pgn>0x3ffff ||
    !Number.isInteger(src) || src<0 || src>255 || !a.slice(6).every(s=>/^[a-fA-F\d]{2}$/.test(s))) return;
  return {bus:"",src,pgn,ns,data:Uint8Array.from(a.slice(6),s=>parseInt(s,16))};
}

export function nmea2000(data: Uint8Array, out:Records) {
  const partial=new Map<string,{ns:bigint;index:number;size:number;body:number[]}>();
  for (const line of lines(data)) {
    const frame=n2kLine(line);
    if (!frame) {out.report.skipped++; continue;}
    const {ns,pgn,src,bus}=frame;
    let bytes=frame.data;
    const root="/"+(bus?bus+"_":"")+"source_"+src;
    if (pgn===129029 && bytes.length===8) {
      const key=root+"_"+pgn+"_"+(bytes[0]>>5);
      const index=bytes[0]&31;
      if (index===0) {
        if (partial.has(key)) out.report.skipped++;
        if (partial.size>=1024) reject("limit");
        partial.set(key,{ns,index:1,size:bytes[1],body:[...bytes.subarray(2)]});
        continue;
      }
      const p=partial.get(key);
      if (!p || ns<p.ns || ns-p.ns>750000000n || p.index!==index || p.size<43 || p.size>223) {
        partial.delete(key);
        out.report.skipped++;
        continue;
      }
      p.index++;
      p.body.push(...bytes.subarray(1));
      if (p.body.length<p.size) continue;
      bytes=Uint8Array.from(p.body.slice(0,p.size));
      partial.delete(key);
    }
    if (pgn===129029 ? bytes.length<43 : bytes.length!==8) {out.report.skipped++;continue;}
    const fields=pgnFields(pgn,bytes);
    if (!fields) {out.report.unsupported++;continue;}
    const suffix=fields.instance!==undefined ? "_"+fields.instance : "";
    out.add(root+"/n2k/"+pgn+suffix,"nmea2000."+pgn,ns,"capture",{pgn,src,...fields,data:[...bytes]});
  }
  out.report.skipped+=partial.size;
}
