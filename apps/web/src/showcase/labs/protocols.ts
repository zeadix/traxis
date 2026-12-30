import { decode } from "../../pro/formats/decode.ts";
import type { ExtDataSource } from "../../extensions/extDataSource";

const utf8 = new TextEncoder();
const day = 1_700_006_400; // 2023-11-15T00:00:00Z
const timestamp = (i:number) => (day + i/10).toFixed(1);
const hex = (x:number) => (x & 255).toString(16).padStart(2,"0").toUpperCase();
const range = Array.from({length:301},(_,i)=>i);
const pulse = (t:number) => Math.exp(-(((t-6)/2.7)**2));
const bank = (t:number) => .54 * Math.exp(-(((t-15)/2.6)**2));
const dbc = [
  'VERSION "traxis synthetic"',
  "NS_ :", "BS_:", "BU_: ECU Logger",
  "BO_ 291 Motion: 6 ECU",
  ' SG_ speed_kph : 0|16@1+ (0.01,0) [0|250] "km/h" Logger',
  ' SG_ steering_deg : 16|16@1- (0.1,0) [-440|440] "deg" Logger',
  ' SG_ throttle_pct : 32|8@1+ (1,0) [0|100] "%" Logger',
  ' SG_ brake_pct : 40|8@1+ (1,0) [0|100] "%" Logger',
].join("\n")+"\n";

function candump(i:number) {
  const t=i/10, speed=Math.round(100*(30+20*Math.tanh((t-6)/2.7)));
  const steer=Math.round(340*Math.sin(t/1.3));
  const bytes=[speed,speed>>8,steer,steer>>8,Math.round(9+73*pulse(t)),0];
  return "("+timestamp(i)+") can0 123#"+bytes.map(hex).join("");
}

// MAVLink v1 on the wire. The TLog capture timestamp is big-endian µs,
// the message itself carries time_boot_ms and little-endian floats.
function flight() {
  const bytes:number[]=[];
  let seq=0;
  for (const i of range) {
    const t=i/10;
    function send(id:number, extra:number, payload:Uint8Array) {
      const stamp=new Uint8Array(8);
      new DataView(stamp.buffer).setBigUint64(0,BigInt(day)*1_000_000n+BigInt(i)*100_000n);
      const body=[payload.length,(seq++)&255,1,1,id,...payload];
      let crc=0xffff;
      for (const b of [...body,extra]) {
        crc^=b;
        for(let j=0;j<8;j++) crc=(crc>>>1)^((crc&1)?0x8408:0);
      }
      bytes.push(...stamp,254,...body,crc&255,crc>>8);
    }
    if (i%10===0) send(0,50,Uint8Array.of(4,0,0,0,2,3,128,4,3));
    const attitude=new Uint8Array(28), a=new DataView(attitude.buffer);
    a.setUint32(0,10000+100*i,true);
    const yaw=1+.45*Math.tanh((t-15)/2);
    [bank(t),.08*Math.sin(t/2),yaw,-2*(t-15)*bank(t)/(2.6**2),
      .04*Math.cos(t/2),.225/Math.cosh((t-15)/2)**2].forEach((x,k)=>a.setFloat32(4+k*4,x,true));
    send(30,39,attitude);
    const hud=new Uint8Array(20), v=new DataView(hud.buffer);
    [12,11,63+3*Math.sin(t/3),Math.cos(t/3)].forEach((x,k)=>v.setFloat32(k*4,x,true));
    v.setInt16(16,Math.round(yaw*180/Math.PI),true);
    v.setUint16(18,50,true);
    send(74,20,hud);
  }
  return Uint8Array.from(bytes);
}

// Same roll manoeuvre in PX4 boot time for independent import. It is kept
// separate from the capture-clock overlay to avoid silently aligning clocks.
function px4() {
  const file=[85,76,111,103,1,18,53,1,...Array(8).fill(0)];
  const add=(code:string,b:Uint8Array)=>file.push(b.length&255,b.length>>8,code.charCodeAt(0),...b);
  add("B",new Uint8Array(40));
  add("F",utf8.encode("vehicle_attitude:uint64_t timestamp;float[4] q;"));
  add("A",Uint8Array.of(0,1,0,...utf8.encode("vehicle_attitude")));
  for (const i of range) {
    const msg=new Uint8Array(26), view=new DataView(msg.buffer);
    view.setUint16(0,1,true);
    view.setBigUint64(2,BigInt(i+100)*100000n,true);
    const half=bank(i/10)/2;
    view.setFloat32(10,Math.cos(half),true);
    view.setFloat32(14,Math.sin(half),true);
    add("D",msg);
  }
  return Uint8Array.from(file);
}

function sentence(i:number, text:string) {
  const check=[...text].reduce((a,c)=>a^c.charCodeAt(0),0);
  return timestamp(i)+" "+(text.startsWith("AI")?"!":"$")+text+"*"+hex(check);
}

function contact(i:number) {
  const bits=Array<string>(168).fill("0");
  const put=(at:number,width:number,n:number)=>bits.splice(at,width,...n.toString(2).padStart(width,"0"));
  put(0,6,18);
  put(8,30,999111222);
  put(46,10,72);
  put(57,28,Math.round((121.478-i*.0000039)*600000));
  put(85,27,Math.round(31.202*600000));
  put(112,12,2700);
  put(124,9,270);
  put(133,6,Math.floor(i/10));
  let payload="";
  for (let p=0;p<bits.length;p+=6) {
    const n=parseInt(bits.slice(p,p+6).join(""),2);
    payload+=String.fromCharCode(n+(n>39?56:48));
  }
  return sentence(i,"AIVDM,1,1,,B,"+payload+",0");
}

function vessel() {
  const messages:string[]=[];
  let lat=31.2, lon=121.474;
  const angle=(x:number,width:number)=>String(Math.floor(x)).padStart(width,"0")+
    ((x%1)*60).toFixed(5).padStart(8,"0");
  for (const i of range) {
    const heading=42+32*Math.tanh((i-240)/12);
    const time="0000"+(i/10).toFixed(1).padStart(4,"0");
    messages.push(sentence(i,["GPRMC",time,"A",angle(lat,2),"N",angle(lon,3),"E","11.0",
      heading.toFixed(2),"151123","","","A"].join(",")),sentence(i,"GPHDT,"+heading.toFixed(2)+",T"));
    if (i%10===0) messages.push(contact(i));
    const step=11*1852/3600/10/111320;
    lon+=step*Math.sin(heading*Math.PI/180)/Math.cos(lat*Math.PI/180);
    lat+=step*Math.cos(heading*Math.PI/180);
  }
  return messages.join("\r\n")+"\r\n";
}

export function protocolFiles() {
  return [
    new File([range.map(candump).join("\n")+"\n"],"motion.log"),
    new File([dbc],"motion.dbc"),
    new File([flight()],"flight.tlog"),
    new File([vessel()],"harbor.nmea"),
    new File([px4()],"flight.ulg"),
  ];
}

export async function addProtocols(ds:ExtDataSource, signal:AbortSignal) {
  const [can,db,air,sea]=protocolFiles();
  const dictionary=new Uint8Array(await db.arrayBuffer());
  for (const file of [can,air,sea]) {
    const bytes=new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    const {samples,report}=decode(file.name,bytes,file===can?dictionary:undefined);
    if (report.skipped || report.unsupported || report.unclocked) throw Error("Incomplete protocol sample");
    for (const {topic,schema,value,size} of samples) {
      // All three synthetic captures share a UTC origin. Align by the
      // decoder's original ns stamp, not each file's first message.
      const t=Number(BigInt(String(value.source_ns))-BigInt(day)*1_000_000_000n);
      if (!ds.ingestJson(topic,schema,t,value,size)) throw Error("Invalid sample timeline");
    }
  }
}
