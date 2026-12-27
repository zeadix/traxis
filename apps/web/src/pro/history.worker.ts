import { expandBatch, type Batch } from "./historyBatch";

self.onmessage = ({data}: MessageEvent<{id: number; batch: Batch}>) => {
  const {id, batch} = data;
  try {
    self.postMessage({id, points: expandBatch(batch)});
  } catch {
    self.postMessage({id, failed: true});
  }
};
