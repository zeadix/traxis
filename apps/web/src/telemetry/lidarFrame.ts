import {decodePointCloud} from "../scene/pointcloud.ts";
import {cityScan, scanPeriodNs} from "./lidarCity.ts";

export const frameId = "base_link";
export const fields = ["x","y","z","intensity"].map((name,i)=>({name,offset:i*4,type:7}));
export const stride = 16;
export const color = {mode:"field",colorField:"intensity"} as const;

// Reuse the packed cloud decoder without serializing several MB of base64.
// Only transferable geometry and the original field buffer cross the thread.
export function lidarFrame(index:number) {
  const scan = cityScan(index);
  const bytes = new Uint8Array(scan.buffer, scan.byteOffset, scan.byteLength);
  const decoded = decodePointCloud({
    frameId, t:index*scanPeriodNs, fields, pointStride:stride, count:scan.length/4, data:bytes,
    pose:{position:{x:0,y:0,z:0}, orientation:{x:0,y:0,z:0,w:1}},
  },color);
  return {index,bytes,decoded};
}
export type Scan = ReturnType<typeof lidarFrame>;
