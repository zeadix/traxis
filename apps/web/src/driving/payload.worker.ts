import init, {TargetPayloadDecoder} from "../convert-pkg/xv_convert_wasm.js";
import {decodeApollo} from "./mapping";
import {bytesOf,type QueryRow} from "../timeline/queryStream";
import type {ChannelLike} from "../panels/registry";
import {historyBuilder} from "./history";

const decoders = new Map<number,TargetPayloadDecoder>();
let history:ReturnType<typeof historyBuilder>;
const text=new TextDecoder("utf8",{fatal:true});
function parse(channel:ChannelLike,row:QueryRow,bytes?:Uint8Array) {
  if(row.value!==undefined)return row.value;
  if(row.size>4*1024*1024||(!bytes&&row.base64===undefined))return;
  try{
    const buffer=bytes??bytesOf(row);
    const enc=channel.encoding.toLowerCase();
    if(enc==="json")return JSON.parse(text.decode(buffer));
    const decoder=decoders.get(channel.id);
    if(decoder)return JSON.parse(decoder.decode(buffer));
    if(!described.has(channel.id)&&enc==="protobuf"&&channel.schemaName==="apollo.canbus.Chassis")return decodeApollo(buffer);
  }catch{ /* An undecodable sample is an explicit gap. */ }
}
let channels:ChannelLike[]=[];
const described=new Set<number>();
self.onmessage=async ({data})=>{
  try {
    let value:unknown;
    switch(data.op){
      case "init":
        channels=data.channels;
        history=historyBuilder(BigInt(data.age),data.profile);
        for(const c of channels){
          const schema=data.schemas[c.id];
          if(!schema?.length)continue;
          described.add(c.id);
          await init();
          try{decoders.set(c.id,new TargetPayloadDecoder(c.encoding.toLowerCase(),schema));}
          catch{ /* Unsupported schema. */ }
        }
        break;
      case "snapshot":
        value=data.rows.map(({id,bytes}:{id:number;bytes:Uint8Array})=>
          parse(channels.find(c=>c.id===id)!,{size:bytes.length,t:0,ns:"0"},bytes));
        break;
      case "batch":
        value=true;
        for(const {index,row} of data.rows){
          const channel=channels[index];
          if(!history.append({channel,ns:BigInt(row.ns),value:parse(channel,row)})){value=false;break;}
        }
        break;
      case "finish": value=history.finish(BigInt(data.end));break;
    }
    self.postMessage({value});
  }catch{self.postMessage({error:true});}
};
