import test from "node:test";
import assert from "node:assert/strict";
import { ExtDataSource } from "../../extensions/extDataSource.ts";
import { decode } from "./decode.ts";
import { selectLog } from "./extensions.ts";

const utf = s => new TextEncoder().encode(s);
function time(us, little=false) {
  const data = new Uint8Array(8);
  new DataView(data.buffer).setBigUint64(0,us,little);
  return [...data];
}

// Independent reflected bit-at-a-time X.25 CRC for generated common packets.
function frame(id,payload,extra,v2=false) {
  const body = v2 ? [payload.length,0,0,5,1,1,id,0,0,...payload] : [payload.length,5,1,1,id,...payload];
  let crc = 0xffff;
  for (const x of [...body,extra]) {
    crc ^= x;
    for (let i=0;i<8;i++) crc=(crc>>1)^((crc&1)?0x8408:0);
  }
  return [v2?253:254,...body,crc&255,crc>>8];
}

test("TLog preserves absolute usec, v1 and truncated v2, and gates heartbeat by CRC",()=>{
  const t = 1749999999999999n;
  const heartbeat = frame(0,[4,0,0,0,11,3,128,4,3],50);
  const attitude = frame(30,[2,0,0,0,0,0,128,63],39,true);
  const log = new Uint8Array([...time(t),...heartbeat,...time(t+123n),...attitude]);
  const {samples} = decode("test.tlog",log);
  assert.equal(samples.length,2);
  assert.equal(samples[0].topic,"/sys_1/mavlink/HEARTBEAT");
  assert.equal(samples[0].value.type,11);
  assert.equal(samples[0].value.armed,true);
  assert.equal(samples[1].value.source_ns,((t+123n)*1000n).toString());
  assert.equal(samples[1].t,123000);
  assert.equal(samples[1].value.roll_deg,180/Math.PI);
  assert.equal(decode("test.mavlink",Uint8Array.from(attitude)).report.clock,"boot");
  heartbeat[8]^=9;
  assert.throws(()=>decode("bad.mavlog",Uint8Array.from(heartbeat)));
  assert.throws(()=>decode("short.tlog",log.slice(0,15)));
});

test("ULog handles subscriptions, nested formats, non-aligned fields and omitted padding",()=>{
  const msg = (tag,bytes)=>[bytes.length&255,bytes.length>>8,tag.charCodeAt(0),...bytes];
  const head = [85,76,111,103,1,18,53,1,...time(0n,true)];
  const defs = [
    ...msg("F",utf("vehicle_attitude:uint64_t timestamp;flag_t flag;float[4] q;uint8_t[7] _padding0;")),
    ...msg("F",utf("flag_t:bool valid;")),
    ...msg("A",[0,1,0,...utf("vehicle_attitude")])
  ];
  const datum = us=>msg("D",[1,0,...time(us,true),1,0,0,128,63,...Array(12).fill(0)]);
  const log = Uint8Array.from([...head,...defs,...datum(500n),...datum(750n)]);
  const {samples}=decode("test.ulg",log);
  assert.equal(samples[0].value.flag.valid,true);
  assert.equal(samples[1].value.roll_deg,0);
  assert.equal(samples[1].t,250000);
  assert.equal(samples[1].topic,"/px4/fmu/out/vehicle_attitude");
  assert.throws(()=>decode("corrupt.ulog",log.slice(0,-1)));
  assert.throws(()=>decode("back.ulg",Uint8Array.from([...log,...datum(1n)])),/time/);
  const bad=Array(40).fill(0); bad[8]=1;
  assert.throws(()=>decode("flags.ulg",Uint8Array.from([...head,...msg("B",bad),...defs,...datum(1n)])),/unsupported/);
  assert.throws(()=>decode("loop.ulg",Uint8Array.from([...head,...msg("F",utf("a:a loop;")),...msg("A",[0,1,0,97])])));
});

function sentence(payload) {
  const checksum=[...payload].reduce((x,c)=>x^c.charCodeAt(0),0).toString(16).padStart(2,"0");
  return (payload.startsWith("AI")?"!":"$")+payload+"*"+checksum;
}
test("NMEA verifies checksums, UTC midnight, depth reference and incomplete fixes",()=>{
  const lines=[
    sentence("GPGGA,235959.999,4312.0,S,01230.0,E,1,07,1.0,9.0,M,0.0,M,,"),
    "$GNHDT,7,T*00",
    sentence("SDDPT,12.1,-0.6,20"),
    sentence("GPGGA,000000.001,,,,,0,00,,,,,,,"),
  ];
  const {samples,report}=decode("vessel.nmea",utf(lines.join("\n")));
  assert.equal(report.skipped,1);
  assert.equal(report.unclocked,1);
  assert.equal(samples[0].value.lat,-43.2);
  assert.equal(samples[0].value.lon,12.5);
  assert.equal(samples[1].value.depth_ref,"transducer");
  assert.equal(samples[1].value.depth_offset_m,-.6);
  assert.equal(samples[1].value.source_clock,"adjacent");
  assert.equal(samples[2].value.lat,undefined);
  assert.equal(samples[2].t,2000000);
  assert.throws(()=>decode("bad.nmea",utf(lines[1])));
  assert.throws(()=>decode("bad.nmea",utf(sentence("SDDPT,broken,-0.6,20"))));
});

test("AIS validates fragment order, signed position and unknown COG/SOG",()=>{
  let bits=Array(168).fill("0");
  const set=(start,width,value)=>bits.splice(start,width,...(value<0?2**width+value:value).toString(2).padStart(width,"0"));
  set(0,6,18); set(8,30,999111222); set(46,10,1023);
  set(57,28,-1200000); set(85,27,3000000); set(112,12,3600); set(124,9,511);
  const payload=bits.join("").match(/.{6}/g).map(b=>{
    const n=parseInt(b,2);
    return String.fromCharCode(n+(n>39?56:48));
  }).join("");
  const first=sentence("AIVDM,2,1,2,B,"+payload.slice(0,14)+",0");
  const last=sentence("AIVDM,2,2,2,B,"+payload.slice(14)+",0");
  const {samples,report}=decode("vessel.ais",utf(first+"\n"+last));
  assert.equal(report.clock,"sequence");
  assert.deepEqual(samples[0].value.targets,[{type:18,mmsi:999111222,lat:5,lon:-2}]);
  assert.throws(()=>decode("vessel.ais",utf(last+"\n"+first)));
  assert.throws(()=>decode("vessel.ais",utf(first)));
});

test("NMEA 2000 CANboat and fast packet PGN 129029 validate lengths and coordinates",()=>{
  const row=(t,pgn,data)=>[t,2,pgn,87,255,data.length,...data.map(b=>b.toString(16).padStart(2,"0"))].join(",");
  const snapshot=new Uint8Array(43);
  const v=new DataView(snapshot.buffer);
  v.setBigInt64(7,55123400000000000n,true);
  v.setBigInt64(15,-110000000000000000n,true);
  snapshot[31]=16;
  snapshot[33]=10;
  const parts=[];
  for(let i=0,offset=0;offset<43;i++){
    const packet=[i];
    if (!i) packet.push(43);
    while(packet.length<8) packet.push(snapshot[offset++]??255);
    parts.push(row("100.0"+i,129029,packet));
  }
  const {samples}=decode("case.n2k",utf([row(99,128267,[0,0x88,0x13,0,0,0x18,0xfc,0]),...parts].join("\n")));
  assert.equal(samples[0].value.depth_m,50);
  assert.equal(samples[0].value.depth_offset_m,-1);
  assert.ok(Math.abs(samples[1].value.lat-5.51234)<1e-8);
  assert.equal(samples[1].value.lon,-11);
  assert.equal(samples[1].value.sats,10);
  assert.throws(()=>decode("bad.n2k",utf(parts.slice(1).join("\n"))));
});

test("Candump + DBC decode signed Motorola and Intel with multiplexing and retain ns precision",()=>{
  const db=utf([
    "BO_ 291 Status: 6 ECU",
    ' SG_ mode M : 0|8@1+ (1,0) [0|255] "" Receiver',
    ' SG_ temp m1 : 15|16@0- (0.1,-5) [-100|100] "C" Receiver',
    ' SG_ mph m2 : 15|16@0+ (1,0) [0|65535] "mph" Receiver',
    ' SG_ rpm : 24|16@1+ (1,0) [0|65535] "rpm" Receiver',
  ].join("\n"));
  const data=utf("(1700000000.000000221) can0 123#01FF9C010200\n(1700000000.000000222) can0 123#020100000100");
  const {samples}=decode("motor.log",data,db);
  assert.deepEqual(samples[0].value.signals,{mode:1,temp:-15,rpm:513});
  assert.deepEqual(samples[1].value.signals,{mode:2,mph:256,rpm:256});
  assert.equal(samples[1].t,1);
  assert.equal(decode("motor.log",data).samples[0].value.id,291);
  assert.throws(()=>decode("motor.log",data,utf("BO_ 291 Status: 1 A\n SG_ bad : 8|16@1+ (1,0) [0|1] \"\" ECU")),/dictionary/);
  assert.throws(()=>decode("data.ais",data,db),/dictionary/);
  const file=new File([],"motor.log"),dbc=new File([],"motor.dbc");
  assert.deepEqual(selectLog([dbc,file]),{file,dictionary:dbc});
  assert.equal(selectLog([dbc]),undefined);
  assert.equal(selectLog([file,file]),undefined);
});

test("In-memory JSON remains available to raw inspectors and never leaks future samples",()=>{
  const ds=new ExtDataSource("mem:protocol");
  const value={voltage:28.1,unit:"µV"};
  assert.ok(ds.ingestJson("/test","demo",10,value));
  assert.equal(ds.ingestJson("/test","demo",8,{}),false);
  assert.equal(ds.decodedAt(1,9),undefined);
  assert.deepEqual(ds.decodedAt(1,10),value);
  const bytes=ds.raw_message_bytes(1,10);
  const raw=JSON.parse(ds.raw_message(1,10));
  assert.equal(raw.size,bytes.length);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(bytes)),value);
  assert.equal(atob(raw.base64),String.fromCharCode(...bytes));
});
