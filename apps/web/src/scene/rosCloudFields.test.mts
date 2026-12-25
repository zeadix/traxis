import assert from "node:assert/strict";
import {test} from "node:test";
import {MAX_POINTS,readNumeric} from "./pointcloud.ts";
import {paintCloud} from "./cloudPaint.ts";
import {rosCloudFields} from "./rosCloudFields.ts";

type Field=[string,number,number,number?];
const xyz:Field[]=[["x",0,7],["y",4,7],["z",8,7]];
function cdr({width=2,height=1,step=12,padding=0,le=true,big=false,fields=xyz}={} as {
  width?:number;height?:number;step?:number;padding?:number;le?:boolean;big?:boolean;fields?:Field[];
}){
  const header=new Uint8Array(4096);
  const view=new DataView(header.buffer);
  header[1]=le?1:0;
  let at=4;
  function u32(n:number){
    at=(at+3)&~3;
    view.setUint32(at,n,le);
    at+=4;
  }
  function str(s:string){
    const raw=new TextEncoder().encode(s);
    u32(raw.length+1);
    header.set(raw,at);
    at+=raw.length+1;
  }
  u32(1);u32(0);str("lidar");
  u32(height);u32(width);u32(fields.length);
  for(const [name,offset,type,count=1] of fields){
    str(name);u32(offset);header[at++]=type;u32(count);
  }
  header[at++]=big?1:0;
  const row=width*step+padding;
  u32(step);u32(row);u32(row*height);
  const bytes=new Uint8Array(at+row*height+5).subarray(5);
  bytes.set(header.subarray(0,at));
  const data=new DataView(bytes.buffer,bytes.byteOffset+at,row*height);
  return {bytes,data};
}

test("ROS signed types map to NumericType independently of header and point endianness",()=>{
  for(const le of [true,false])for(const big of [true,false]){
    const {bytes,data}=cdr({le,big,step:32,fields:[...xyz,["intensity",12,3],["u16",14,4],
      ["i8",16,1],["u8",17,2],["i32",18,5],["u32",22,6],["rgba",26,7]]});
    data.setInt16(12,-100,!big); data.setInt16(44,320,!big);
    data.setUint32(26,0xffff0000,!big);
    const fields=rosCloudFields(bytes,2)!;
    assert.equal(fields.view.buffer,bytes.buffer);
    assert.equal(fields.view.byteOffset,data.byteOffset);
    assert.equal(fields.littleEndian,!big);
    assert.deepEqual(fields.fields.map(f=>f.type),[7,7,7,4,3,2,1,6,5,5]);
    assert.equal(fields.base(1),32);
    const frame={vertexData:new Float32Array(14),fields};
    const options={original:false,tint:{r:1,g:1,b:1,a:1}};
    const scalar=paintCloud(frame,{...options,mode:"field",field:"intensity"});
    assert.deepEqual(scalar.legend?.range,[-100,320]);
    const packed=paintCloud(frame,{...options,mode:"packed"});
    assert.deepEqual([...packed.vertexData.slice(3,7)],[1,0,0,1]);
    assert.equal(data.getUint32(26,!big),0xffff0000);
  }
});

test("padded rows skip NaNs and f64 coordinates that overflow WASM's f32 conversion",()=>{
  const {bytes,data}=cdr({width:3,height:2,step:20,padding:9,big:true,
    fields:[["x",0,7],["y",4,7],["z",8,8],["rgb",16,7]]});
  data.setFloat32(20,NaN);
  data.setFloat32(69+4,-Infinity);
  data.setFloat64(69+20+8,Number.MAX_VALUE);
  data.setUint32(69+40+16,0xffcafe01);
  const fields=rosCloudFields(bytes,3)!;
  assert.deepEqual([0,1,2].map(fields.base),[0,40,109]);
  const rgb=fields.fields.find(f=>f.name==="rgb")!;
  assert.equal(readNumeric(fields.view,fields.base(2)+rgb.offset,rgb.type,fields.littleEndian),0xffcafe01);
  for(const wrong of [1,2,4,5,6,7])assert.equal(rosCloudFields(bytes,wrong),undefined);
});

test("two-million-point sampling maps to the same source rows before any valid-point filtering",()=>{
  const width=MAX_POINTS/2+1;
  const {bytes}=cdr({width,height:2,step:3,padding:5,fields:[["x",0,2],["y",1,2],["z",2,2]]});
  const fields=rosCloudFields(bytes,MAX_POINTS)!;
  assert.equal(fields.base(0),0);
  assert.equal(fields.base(MAX_POINTS/2-1),(width-2)*3);
  assert.equal(fields.base(MAX_POINTS/2),width*3+5);
  assert.equal(fields.base(MAX_POINTS-1),(width*2-2)*3+5);
  assert.equal(rosCloudFields(bytes,MAX_POINTS-1),undefined);
});

test("empty clouds, truncated CDR, bad dimensions, offsets or missing coordinates are discarded",()=>{
  const {bytes}=cdr();
  for(let cut=0;cut<bytes.length;cut++)assert.equal(rosCloudFields(bytes.subarray(0,cut),2),undefined);
  for(const n of [0,-1,NaN,1.5,MAX_POINTS+1])assert.equal(rosCloudFields(bytes,n),undefined);
  assert.equal(rosCloudFields(cdr({width:0}).bytes,0),undefined);
  assert.equal(rosCloudFields(cdr({fields:xyz.slice(1)}).bytes,2),undefined);
  assert.equal(rosCloudFields(cdr({step:11}).bytes,2),undefined);
  assert.equal(rosCloudFields(cdr({padding:-1}).bytes,2),undefined);
  assert.equal(rosCloudFields(cdr({fields:[...xyz,["intensity",11,3]]}).bytes,2),undefined);
  assert.equal(rosCloudFields(cdr({fields:[...xyz,["bad",0,9]]}).bytes,2),undefined);
  assert.equal(rosCloudFields(cdr({fields:Array(65).fill(xyz[0])}).bytes,2),undefined);
});
