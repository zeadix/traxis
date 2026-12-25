// Only convert SDR frames with no crop scaling, orientation or HDR correction.
// One temporary RGBA surface per consumer (up to 8 MiB).
function supported(frame: VideoFrame) {
  const { displayWidth: width, displayHeight: height, visibleRect, format } = frame;
  const { rotation, flip } = frame as VideoFrame & { rotation?: number; flip?: boolean };
  return (
    !rotation &&
    !flip &&
    (format === "I420" || format === "NV12") &&
    width * height <= 2 ** 21 &&
    width === visibleRect?.width &&
    height === visibleRect.height &&
    (frame.colorSpace.transfer == null || ["bt709", "iec61966-2-1", "smpte170m"].includes(frame.colorSpace.transfer))
  );
}

export class VideoPixels {
  private scratch?: ImageData;
  private expiry?: ReturnType<typeof setTimeout>;
  private busy = false;
  private disabled = false;

  get bytes() { return this.scratch?.data.byteLength ?? 0; }

  clear() {
    clearTimeout(this.expiry);
    this.scratch = undefined;
  }

  async use<T>(frame: VideoFrame, consume: (pixels: ImageData) => T | Promise<T>): Promise<T | undefined> {
    if (this.busy || this.disabled || !supported(frame)) return;
    this.busy = true;
    clearTimeout(this.expiry);
    const { displayWidth: width, displayHeight: height } = frame;
    try {
      if (this.scratch?.width !== width || this.scratch.height !== height)
        this.scratch = new ImageData(width, height);
      const pixels = this.scratch;
      const planes = await frame.copyTo(pixels.data, { format: "RGBA" });
      // Some older engines silently ignore format and return YUV planes.
      if (planes.length === 1 && planes[0].offset === 0 && planes[0].stride === width * 4) {
        const result = await consume(pixels);
        if (this.scratch === pixels) this.expiry = setTimeout(() => this.clear(), 2000);
        return result;
      }
    } catch {
      // Native drawImage/createImageBitmap can still use the original frame.
    } finally {
      this.busy = false;
    }
    this.clear();
    this.disabled = true;
  }
}

export function directRaster(ctx: CanvasRenderingContext2D, displayed: (ts: number) => void, failed: (error: unknown) => void) {
  const pixels = new VideoPixels();
  let serial = 0;
  let disposed = false;
  async function render(frame: VideoFrame) {
    const id = ++serial;
    try {
      if (disposed) return;
      const {canvas} = ctx;
      if (canvas.width !== frame.displayWidth) canvas.width = frame.displayWidth;
      if (canvas.height !== frame.displayHeight) canvas.height = frame.displayHeight;
      const copied = await pixels.use(frame, image => {
        if (id === serial) ctx.putImageData(image, 0, 0);
        return true;
      });
      if (id !== serial) return;
      if (!copied) ctx.drawImage(frame, 0, 0);
      canvas.dataset.raster = copied ? "direct-rgba" : "direct";
      displayed(frame.timestamp);
    } catch (error) {
      if (id === serial) failed(error);
    } finally {
      frame.close();
    }
  }
  return {render, dispose() { disposed = true; serial++; pixels.clear(); }};
}
