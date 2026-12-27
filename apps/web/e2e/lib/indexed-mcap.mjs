import assert from "node:assert/strict";
import { zstdCompressSync } from "node:zlib";
const cat = (...parts) => Buffer.concat(parts);
const num = (n, len = 8) => {
  const b = Buffer.alloc(len);
  if (len === 8) b.writeBigUInt64LE(BigInt(n));
  else b.writeUIntLE(n, 0, len);
  return b;
};
const str = (s) => cat(num(Buffer.byteLength(s), 4), Buffer.from(s));
const record = (op, ...parts) => cat(num(op, 1), num(cat(...parts).length), ...parts);
const magic = Buffer.from([137, 77, 67, 65, 80, 48, 13, 10]);
export function sparse(total, write, seconds = 0, topic = "/speed") {
  const header = cat(magic, record(1, str(""), str("xv-range-test")));
  const channel = record(4, num(1, 2), num(0, 2), str(topic), str("json"), num(0, 4));
  const chunks = [],
    indexes = [];
  for (let i = 0; i < 130; i++) {
    const time = num(1_700_000_000_000_000_000n + BigInt(i+seconds) * 1000000000n);
    const msg = record(5, num(1, 2), num(i, 4), time, time, Buffer.from(JSON.stringify({ speed: i })));
    const chunk = record(6, time, time, num(msg.length), num(0, 4), str(""), num(msg.length), msg);
    chunks.push(chunk);
    indexes.push(
      record(8, time, time, num(0), num(chunk.length), num(0, 4), num(0), str(""), num(msg.length), num(msg.length)),
    );
  }
  const end = record(15, num(0, 4));
  const start = total - 37 - channel.length - cat(...indexes).length;
  const pos = start - end.length - cat(...chunks).length;
  let cursor = pos;
  indexes.forEach((b, i) => {
    b.writeBigUInt64LE(BigInt(cursor), 25);
    cursor += chunks[i].length;
  });
  const head = cat(header, num(129, 1), num(pos - header.length - 9));
  const tail = cat(...chunks, end, channel, ...indexes, record(2, num(start), num(0), num(0, 4)), magic);
  assert.equal(pos + tail.length, total);
  write?.(head, tail, pos);
  return (lo, hi) => {
    assert.ok(lo >= pos || hi < head.length);
    return lo >= pos ? tail.subarray(lo - pos, hi - pos + 1) : head.subarray(lo, hi + 1);
  };
}

// Two Annex B streams and a small XYZ cloud at each recording time.
export function cameraRecording(packets, { perMessage = false, transforms = false, stepNs = 100000000n } = {}) {
  const header = cat(magic, record(1, str(""), str("xv-camera-test")));
  const schema = (id,name) => record(3,num(id,2),str("foxglove."+name),str("protobuf"),num(0,4));
  const channel = (id,type,topic) => record(4,num(id,2),num(type,2),str(topic),str("protobuf"),num(0,4));
  const types = cat(schema(1,"CompressedVideo"),schema(2,"PointCloud"),
    channel(1,1,"/left"),channel(2,1,"/right"),channel(3,2,"/lidar"),
    ...(transforms ? [
      record(3,num(3,2),str("foxglove.FrameTransform"),str("jsonschema"),num(0,4)),
      record(4,num(4,2),num(3,2),str("/pose"),str("json"),num(0,4)),
      record(4,num(5,2),num(3,2),str("/tf_static"),str("json"),num(0,4)),
    ] : []));
  const uint = n => n < 128 ? [n] : [(n & 127) | 128,...uint(n >>> 7)];
  const field = (id,b) => Buffer.from([id*8+2,...uint(b.length),...b]);
  const cloud = Buffer.from(new Float32Array([1,2,3, 2,1,0, -1,3,1]).buffer);
  const xyz = cat(field(2,Buffer.from("map")),Buffer.from([32,12]),
    ...["x","y","z"].map((name,i)=>field(5,cat(field(1,Buffer.from(name)),Buffer.from([16,4*i,24,7])))),
    field(6,cloud));
  const time = i=>num(1000000000n+BigInt(i)*stepNs);
  const messages = packets.map((data,i)=>{
    const msg = (id,payload) => record(5,num(id,2),num(i,4),time(i),time(i),payload);
    const video=cat(field(3,data),field(4,Buffer.from("h264")));
    const tf = (id, parent, child) => msg(id, Buffer.from(JSON.stringify({
      parent_frame_id:parent,child_frame_id:child,
      translation:{x:i,y:0,z:0},rotation:{x:0,y:0,z:0,w:1}
    })));
    return cat(msg(1,video),msg(2,video),msg(3,xyz),
      ...(transforms && [10,100,190].includes(i) ? [tf(4,"map","base")] : []),
      ...(transforms && i===12 ? [tf(5,"base","laser")] : []));
  });
  const chunks = [], indexes = [];
  let offset = header.length;
  const stride = perMessage ? 1 : messages.length;
  for (let i = 0; i < messages.length; i += stride) {
    const body = cat(...(i ? [] : [types]), ...messages.slice(i, i + stride));
    const interval = cat(time(i), time(i + stride - 1));
    const chunk = record(6, interval, num(body.length), num(0,4), str(""), num(body.length), body);
    chunks.push(chunk);
    const offsets = [];
    let indexBytes = 0;
    if (transforms) {
      for (let pos=0; pos<body.length; pos+=9+Number(body.readBigUInt64LE(pos+1))) {
        if (body[pos] !== 5) continue;
        const id = body.readUInt16LE(pos+9);
        const messageIndex = record(7,num(id,2),num(16,4),time(i),num(pos));
        offsets.push(num(id,2),num(offset + chunk.length + indexBytes));
        chunks.push(messageIndex);
        indexBytes += messageIndex.length;
      }
    }
    const entries = cat(...offsets);
    indexes.push(record(8, interval, num(offset), num(chunk.length), num(entries.length,4), entries,
      num(indexBytes), str(""), num(body.length), num(body.length)));
    offset += chunk.length + indexBytes;
  }
  const dataEnd = record(15, num(0,4));
  return cat(header, ...chunks, dataEnd, types, ...indexes,
    record(2, num(offset + dataEnd.length), num(0), num(0,4)), magic);
}

// Each padded, zstd-compressed chunk occupies its own 16 MiB decode
// window. The two RawImage wire layouts describe the same UYVY pixels.
export function rawWindows(count) {
  const header = cat(magic, record(1, str(""), str("xv-window-test")));
  const schema = (id,name) => record(3,num(id,2),str("foxglove."+name),str("protobuf"),num(0,4));
  const channel = (id,type,topic) => record(4,num(id,2),num(type,2),str(topic),str("protobuf"),num(0,4));
  const types = cat(schema(1,"RawImage"),schema(2,"ImageAnnotations"),
    channel(1,1,"/camera/left"),channel(2,1,"/camera/right"),channel(3,2,"/camera/image/overlay"),
    record(3,num(3,2),str("foxglove.SceneUpdate"),str("jsonschema"),num(0,4)),
    record(4,num(4,2),num(3,2),str("/scene"),str("json"),num(0,4)));
  const time = i => num(1000000000n + BigInt(i) * 80000000n);
  const chunks = [], indexes = [];
  const pad = record(128,Buffer.alloc(8*1024*1024));
  let offset = header.length;
  for (let i=0; i<count*3; i+=3) {
    const messages = [];
    for (let j=i;j<i+3;j++) {
      const msg = (id,bytes) => record(5,num(id,2),num(j,4),time(j),time(j),Buffer.from(bytes));
      const data = j%2 ? [128,235,128,16] : [128,16,128,235];
      messages.push(msg(1,[21,2,0,0,0,29,1,0,0,0,34,4,...Buffer.from("uyvy"),45,4,0,0,0,50,4,...data]));
      // No new sample for camera 2 in one window. Its previous frame stays visible.
      if (i!==12) messages.push(msg(2,[24,2,32,1,42,4,...Buffer.from("uyvy"),48,4,58,4,...data]));
      messages.push(msg(3,[10,0]));
      // Sparse state spans several windows. A short-lived second entity
      // expires without a new message. The last update deletes the car.
      if ([0,10,19,24].includes(j)) {
        const car = {id:"car",frame_id:"map",cubes:[{
          pose:{position:{x:j,y:0,z:0},orientation:{x:0,y:0,z:0,w:1}},
          size:{x:4,y:2,z:1},color:{r:1,g:0,b:0,a:1}
        }]};
        const entities = [car];
        if (j===0) entities.push({...car,id:"brief",lifetime:{nsec:320000000}});
        const update = j===24 ? {deletions:[{type:1}]} : {entities};
        messages.push(msg(4,JSON.stringify({speed:j,...update})));
      }
    }
    const raw = cat(...(i===0 ? [types] : []),...messages,pad);
    const compressed = zstdCompressSync(raw);
    const span = cat(time(i),time(i+2));
    const chunk = record(6,span,num(raw.length),num(0,4),str("zstd"),num(compressed.length),compressed);
    chunks.push(chunk);
    indexes.push(record(8,span,num(offset),num(chunk.length),num(0,4),num(0),str("zstd"),
      num(compressed.length),num(raw.length)));
    offset += chunk.length;
  }
  const end = record(15,num(0,4));
  return cat(header,...chunks,end,types,...indexes,record(2,num(offset+end.length),num(0),num(0,4)),magic);
}

// Robot description is latched once, in the first of three 64-chunk pages.
// Use a delayed declaration to catch a model leaking backwards across seeks.
export function robotRecording() {
  const header=cat(magic,record(1,str(""),str("xv-robot")));
  const channel=(id,topic)=>record(4,num(id,2),num(0,2),str(topic),str("json"),num(0,4));
  const channels=cat(channel(1,"/joint_states"),channel(2,"/robot_description"));
  const xml='<robot name="indexed"><link name="base"><visual><geometry><box size="1 1 1"/></geometry></visual></link></robot>';
  const chunks=[], indexes=[];
  let offset=header.length+channels.length;
  for (let i=0;i<130;i++) {
    const time=num(1700000000000000000n+BigInt(i)*1000000000n);
    const message=(id,value)=>record(5,num(id,2),num(i,4),time,time,Buffer.from(JSON.stringify(value)));
    const payload=cat(message(1,{name:["arm"],position:[i/100]}),i===1 ? message(2,{data:xml}) : Buffer.alloc(0));
    const chunk=record(6,time,time,num(payload.length),num(0,4),str(""),num(payload.length),payload);
    indexes.push(record(8,time,time,num(offset),num(chunk.length),num(0,4),num(0),str(""),num(payload.length),num(payload.length)));
    chunks.push(chunk);
    offset+=chunk.length;
  }
  const dataEnd=record(15,num(0,4));
  return cat(header,channels,...chunks,dataEnd,channels,...indexes,record(2,num(offset+dataEnd.length),num(0),num(0,4)),magic);
}
