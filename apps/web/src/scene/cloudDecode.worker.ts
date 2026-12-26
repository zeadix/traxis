import {decodePointCloud, pickColorMode, type PointCloudMessage, type PointCloudDecodeOptions} from "./pointcloud";

export interface CloudJob {
  message: PointCloudMessage<Uint8Array>;
  budget:number;
  transform?: ReturnType<NonNullable<PointCloudDecodeOptions["resolveFrame"]>>;
}
export function expand({message,budget,transform}:CloudJob){
  const style=pickColorMode(message.fields);
  const {fields,...points}=decodePointCloud(message,{...style,retainFields:true,maxPoints:budget,
    resolveFrame:transform?()=>transform:undefined});
  const offsets=fields?new Uint32Array(points.vertexCount):undefined;
  if(fields&&offsets) for(let i=0;i<offsets.length;i++)offsets[i]=fields.base(i);
  return {points,style,offsets,bytes:message.data,fields:message.fields};
}
self.onmessage=(e:MessageEvent<CloudJob>)=>{
  const result=expand(e.data);
  const transfer:Transferable[]=[result.points.vertexData.buffer,result.bytes.buffer];
  if(result.offsets)transfer.push(result.offsets.buffer);
  self.postMessage(result,{transfer});
};
