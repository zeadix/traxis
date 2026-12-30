import { TelemetrySource } from "./source.ts";
import { labels } from "./labels.ts";

// Compact ID lists with the same timestamps and business IDs as the JSON detections.
// The lifecycle worker receives the actual wire bytes, never a pre-decoded stand-in.
const utf8 = new TextEncoder();
function rosList(ids:string[], cdr:boolean) {
  const bytes:number[] = cdr ? [0,1,0,0] : [];
  function size(n:number) {
    if (cdr) while (bytes.length % 4) bytes.push(0);
    bytes.push(n & 255,n >> 8 & 255,n >> 16 & 255,n >>> 24);
  }
  size(ids.length);
  for (const id of ids) {
    const text=utf8.encode(id);
    size(text.length + (cdr ? 1 : 0));
    bytes.push(...text);
    if (cdr) bytes.push(0);
  }
  return Uint8Array.from(bytes);
}

// All field numbers below are in 1..15. Lengths use regular unsigned varints.
function bytesField(field:number, data:string|number[]) {
  const payload = typeof data==="string" ? utf8.encode(data) : data;
  let n=payload.length;
  const tag=[field * 8 + 2];
  while (n>=128) {tag.push(n & 127 | 128); n >>>= 7;}
  return [...tag,n,...payload];
}

function protoSchema() {
  // FileDescriptorSet for message Entity { string id = 1; }
  // and message Detections { repeated Entity entities = 1; }
  const id = [...bytesField(1,"id"),24,1,32,1,40,9];
  const entities = [...bytesField(1,"entities"),24,1,32,3,40,11,...bytesField(6,".traxis.Entity")];
  return bytesField(1,[
    ...bytesField(1,"traxis.proto"),...bytesField(2,"traxis"),...bytesField(12,"proto3"),
    ...bytesField(4,[...bytesField(1,"Entity"),...bytesField(2,id)]),
    ...bytesField(4,[...bytesField(1,"Detections"),...bytesField(2,entities)]),
  ]);
}

const rosSchema = utf8.encode("Entity[] entities\n============\nMSG: traxis/Entity\nstring id\n");
const formats = [
  {topic:"/tracking/ros2",encoding:"cdr",schemaName:"traxis/msg/Detections",type:"ros2msg",definition:rosSchema,
    encode:(ids:string[])=>rosList(ids,true)},
  {topic:"/tracking/ros1",encoding:"ros1",schemaName:"traxis/Detections",type:"ros1msg",definition:rosSchema,
    encode:(ids:string[])=>rosList(ids,false)},
  {topic:"/tracking/protobuf",encoding:"protobuf",schemaName:"traxis.Detections",type:"protobuf",definition:protoSchema(),
    encode:(ids:string[])=>Uint8Array.from(ids.flatMap(id=>bytesField(1,bytesField(1,id))))},
];

export class TrackingSource extends TelemetrySource {
  private schemas = new Map<number,Uint8Array>();

  encodeDetections(logTimeNs:number, ids:string[]) {
    const value = {entities:ids.map(id=>({id}))};
    for (const {topic,encoding,schemaName,type,definition,encode} of formats) {
      if (!this.ingestDecoded({topic,encoding,schemaName,logTimeNs},encode(ids),value))
        throw Error(labels().deviceError);
      const channel=this.channelIdOf(topic)!;
      if (!this.schemas.has(channel)) {
        const prefix = utf8.encode(type+"\0"+schemaName+"\0");
        this.schemas.set(channel,Uint8Array.from([...prefix,...definition]));
      }
    }
  }

  target_schema(channel:number) {
    // Reader transfers the returned buffer to the decode worker.
    return this.schemas.get(channel)?.slice();
  }

  override query_messages(channel:number,t0:number,t1:number,filter:string,limit:number) {
    const json=super.query_messages(channel,t0,t1,filter,limit);
    if (!this.schemas.has(channel)) return json;
    // These generated channels contain exactly one record per 100 ms scan.
    const result=JSON.parse(json) as {messages:{t:number}[]};
    return JSON.stringify({messages:result.messages.map(row=>JSON.parse(this.raw_message(channel,row.t)))});
  }
}
