import {lidarFrame} from "./lidarFrame.ts";

self.onmessage = ({data:index}:MessageEvent<number>) => {
  const scan = lidarFrame(index);
  self.postMessage(scan, {transfer:[scan.bytes.buffer,scan.decoded.vertexData.buffer]});
};
