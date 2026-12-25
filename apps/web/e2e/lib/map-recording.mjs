// A deterministic MCAP with real ROS2 CDR, protobuf and JSON wire layouts.
// node apps/web/e2e/lib/map-recording.mjs /tmp/gps-demo.mcap
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const concat = (...parts) => Buffer.concat(parts);
const integer = (n,len=8) => {
  const b = Buffer.alloc(len);
  if (len===8) b.writeBigUInt64LE(BigInt(n));
  else b.writeUIntLE(n,0,len);
  return b;
};
const double = n => {const b=Buffer.alloc(8); b.writeDoubleLE(n); return b;};
const bytes = v => concat(integer(v.length,4),v);
const str = s => bytes(Buffer.from(s));
const record = (op,...parts) => {
  const body=concat(...parts);
  return concat(integer(op,1),integer(body.length),body);
};
const magic = Buffer.from([137,77,67,65,80,48,13,10]);
const start = 1_700_000_000_000_000_000n;
const step = 100_000_000n;
const stamp = i => integer(start+BigInt(i)*step);
const end = 300;
const msgDef = `std_msgs/Header header
sensor_msgs/NavSatStatus status
float64 latitude
float64 longitude
float64 altitude
float64[9] position_covariance
uint8 position_covariance_type
================================================================================
MSG: std_msgs/Header
builtin_interfaces/Time stamp
string frame_id
================================================================================
MSG: sensor_msgs/NavSatStatus
int8 status
uint16 service
================================================================================
MSG: builtin_interfaces/Time
int32 sec
uint32 nanosec
`;
const localDef = `demo_msgs/Position gps
float64 heading
float64 speed
int32 quality
================================================================================
MSG: demo_msgs/Position
float64 latitude
float64 longitude
float64 altitude
`;

// Length-delimited protobuf fields and the subset descriptor shipped in this file.
const field = (n,value) => {
  const b=Buffer.from(value);
  const len=b.length;
  return concat(Buffer.from([8*n+2,...(len<128?[len]:[128+(len&127),len>>7])]),b);
};
const message = (name,fields) => field(4,concat(field(1,name),...fields.map(
  ([key,num,type=1,label=1,typeName])=>field(2,concat(
    field(1,key),Buffer.from([24,num,32,label,40,type]),typeName ? field(6,typeName) : Buffer.alloc(0),
  )),
)));
const locationDef = field(1,concat(field(1,"foxglove/LocationFix.proto"),field(2,"foxglove"),
  message("Vector3",[["x",1],["y",2],["z",3]]),
  message("LocationFix",[
    ["latitude",1],["longitude",2],["altitude",3],["position_covariance",4,1,3],
    ["position_covariance_type",5,13],["frame_id",7,9],["heading",10],
    ["velocity",11,11,1,".foxglove.Vector3"],
  ]),
  field(12,"proto3")));

function channel(id,topic,name,encoding,definition="") {
  const format={json:"jsonschema",cdr:"ros2msg",protobuf:"protobuf"}[encoding];
  return concat(record(3,integer(id,2),str(name),str(format),bytes(Buffer.from(definition))),
    record(4,integer(id,2),integer(id,2),str(topic),str(encoding),integer(0,4)));
}
const channels=concat(
  channel(1,"/gps/fix","sensor_msgs/msg/NavSatFix","cdr",msgDef),
  channel(2,"/navigation/fused","demo.FusedPosition","json","{}"),
  channel(3,"/manual","demo.Survey","json","{}"),
  channel(4,"/nav/location","foxglove.LocationFix","protobuf",locationDef),
  channel(5,"/local/solution","demo_msgs/msg/GpsSolution","cdr",localDef),
);

// Three straights and two 90° bends with constant arc-length spacing.
// The comparison solutions have small, deliberate lateral offsets.
export function mapSample(i,source=1) {
  const angle=Math.PI/2;
  const r=34, arc=r*angle;
  const distance=13*i/10;
  let x=0, y=distance, a=0;
  if (distance>92) {
    a=Math.min(angle,(distance-92)/r);
    x=r*(1-Math.cos(a));
    y=92+r*Math.sin(a);
  }
  if (distance>92+arc) x+=Math.min(128,distance-92-arc);
  if (distance>220+arc) {
    a=angle+Math.min(angle,(distance-220-arc)/r);
    x=128+r*(1-Math.cos(a));
    y=92+r*Math.sin(a)-Math.max(0,distance-220-2*arc);
  }
  const cross=(source-1)*(1.6+Math.sin(i/16)*0.5);
  const latitude=31.224+(y-cross*Math.sin(a))/111320;
  const longitude=121.465+(x+cross*Math.cos(a))/(111320*Math.cos(31.224*Math.PI/180));
  return {latitude,longitude,altitude:11+Math.sin(i/25),heading:a*180/Math.PI,speed:13,
    quality:i<68?0:i<170?1:2,accuracy:1.5+Math.sin(i/20)};
}

const cdrHeader=Buffer.from([0,1,0,0]);
function payload(id,i) {
  const {latitude,longitude,altitude,heading,speed,quality,accuracy}=mapSample(i,id);
  const position=concat(double(latitude),double(longitude),double(altitude));
  const variance=accuracy*accuracy;
  const covariance=concat(...[variance,0,0,0,variance,0,0,0,4].map(double));
  if (id===1) {
    const status=i>=100 && i<160 ? 255 : quality; // int8 -1 = STATUS_NO_FIX
    const time=start+BigInt(i)*step;
    return concat(cdrHeader,integer(Number(time/1_000_000_000n),4),integer(Number(time%1_000_000_000n),4),
      str("gps\0"),Buffer.from([status,0,1,0,0,0,0,0]),position,covariance,Buffer.from([2]));
  }
  if (id===2) return Buffer.from(JSON.stringify({position:{latitude,longitude,altitude},heading,speed,quality,accuracy}));
  if (id===3) return Buffer.from(JSON.stringify({custom:{north:latitude,east:longitude}}));
  if (id===4) {
    // Velocity is ENU in m/s, heading is clockwise from north in radians.
    const a=heading*Math.PI/180;
    const velocity=concat(Buffer.of(9),double(speed*Math.sin(a)),Buffer.of(17),double(speed*Math.cos(a)),
      Buffer.of(25),double(.4*Math.cos(i/25)));
    return concat(Buffer.of(9),double(latitude),Buffer.of(17),double(longitude),Buffer.of(25),
      double(altitude),field(4,covariance),Buffer.of(40,2),field(7,"gps"),Buffer.of(81),double(a),field(11,velocity));
  }
  return concat(cdrHeader,position,double(heading),double(speed),integer(quality,4));
}

export function mapRecording() {
  const header=concat(magic,record(1,str(""),str("xvdata-map-fixture")));
  const messages=[channels], indices=new Map();
  let offset=channels.length;
  for(let i=0;i<=end;i++) for(let id=1;id<=5;id++) {
    const msg=record(5,integer(id,2),integer(i,4),stamp(i),stamp(i),payload(id,i));
    if(!indices.has(id)) indices.set(id,[]);
    indices.get(id).push(stamp(i),integer(offset));
    messages.push(msg);
    offset+=msg.length;
  }
  const raw=concat(...messages);
  const chunk=record(6,stamp(0),stamp(end),integer(raw.length),integer(0,4),str(""),integer(raw.length),raw);
  const offsetTable=[], msgIndices=[];
  let next=header.length+chunk.length;
  for (const [id,entries] of indices) {
    const msgIndex=record(7,integer(id,2),bytes(concat(...entries)));
    offsetTable.push(integer(id,2),integer(next));
    msgIndices.push(msgIndex);
    next+=msgIndex.length;
  }
  const index=record(8,stamp(0),stamp(end),integer(header.length),integer(chunk.length),bytes(concat(...offsetTable)),
    integer(next-header.length-chunk.length),str(""),integer(raw.length),integer(raw.length));
  const dataEnd=record(15,integer(0,4));
  return concat(header,chunk,...msgIndices,dataEnd,channels,index,
    record(2,integer(next+dataEnd.length),integer(0),integer(0,4)),magic);
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw Error("Pass a new output path for the synthetic MCAP");
  writeFileSync(process.argv[2],mapRecording(),{flag:"wx"});
}
