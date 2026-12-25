import { VideoPixels } from "./videoPixels.ts";

const pixels = new VideoPixels();

self.onmessage = async ({ data }: MessageEvent<{ id: number; frame: VideoFrame }>) => {
  const { id, frame } = data;
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await pixels.use(frame, image => createImageBitmap(image)) ?? await createImageBitmap(frame);
    self.postMessage(
      { id, bitmap, ts: frame.timestamp, scratchBytes: pixels.bytes },
      { transfer: [bitmap] },
    );
  } catch {
    bitmap?.close();
    self.postMessage({ id });
  } finally {
    frame.close();
  }
};
export {};
