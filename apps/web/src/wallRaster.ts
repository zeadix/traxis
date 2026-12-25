type Reply = { id: number; bitmap?: ImageBitmap; ts: number };
type Lane = { worker: Worker; users: Map<number, (r?: Reply) => void> };
const lanes = new Set<Lane>();
let seq = 0;
function laneForView(): Lane {
  const max = Math.min(9, Math.max(1, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
  if (lanes.size >= max) return [...lanes].sort((a, b) => a.users.size - b.users.size)[0];
  const worker = new Worker(new URL("./wallRaster.worker.ts", import.meta.url), { type: "module" });
  const lane: Lane = { worker, users: new Map() };
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    const handle = lane.users.get(data.id);
    if (handle) handle(data);
    else data.bitmap?.close();
  };
  worker.onerror = worker.onmessageerror = () => {
    for (const cb of [...lane.users.values()]) cb();
  };
  lanes.add(lane);
  return lane;
}

type Tile = { send: (frame: VideoFrame) => void; display: (reply: Reply) => void };
// Batch each wall independently. A slow camera may miss the next batch,
// but cannot queue an unbounded number of decoded images.
class Wall {
  pending = new Map<Tile, VideoFrame>();
  batch = new Map<Tile, Reply | undefined>();
  raf = 0;
  members = new Set<Tile>();
  submit(tile: Tile, frame: VideoFrame) {
    this.pending.get(tile)?.close();
    this.pending.set(tile, frame);
    this.schedule();
  }
  schedule() {
    if (this.batch.size || !this.pending.size) return;
    // A complete cohort can start immediately. Give a partial group until
    // the next repaint, so a stopped or slower track cannot block playback.
    if (this.members.size > 1 && this.pending.size === this.members.size) {
      if (this.raf) cancelAnimationFrame(this.raf);
      this.dispatch();
    } else if (!this.raf) this.raf = requestAnimationFrame(() => this.dispatch());
  }
  dispatch() {
    this.raf = 0;
    const frames = this.pending;
    this.pending = new Map();
    for (const tile of frames.keys()) this.batch.set(tile, undefined);
    for (const [tile, frame] of frames) tile.send(frame);
  }
  finish() {
    for (const reply of this.batch.values()) if (!reply) return;
    const ready = this.batch;
    this.batch = new Map();
    for (const [tile, reply] of ready) if (reply) tile.display(reply);
    this.schedule();
  }
  remove(tile: Tile) {
    this.members.delete(tile);
    this.pending.get(tile)?.close();
    this.pending.delete(tile);
    this.batch.get(tile)?.bitmap?.close();
    this.batch.delete(tile);
    if (!this.pending.size && this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    this.finish();
  }
}
const walls = new WeakMap<object, Wall>();
export function wallRaster(
  owner: object,
  canvas: HTMLCanvasElement,
  displayed: (ts: number) => void,
  fallback: () => void,
) {
  const lane = laneForView();
  const wall = walls.get(owner) ?? new Wall();
  walls.set(owner, wall);
  const id = ++seq;
  let timer: number | undefined;
  let copy: CanvasRenderingContext2D | null = null;
  function dispose() {
    if (!lane.users.delete(id)) return;
    clearTimeout(timer);
    wall.remove(tile);
    if (!lane.users.size) {
      lane.worker.terminate();
      lanes.delete(lane);
    }
  }
  function fail() {
    if (!lane.users.has(id)) return;
    dispose();
    fallback();
  }
  const tile: Tile = {
    send(frame) {
      timer = window.setTimeout(fail, 2500);
      try {
        lane.worker.postMessage({ id, frame }, [frame]);
      } catch {
        frame.close();
        fail();
      }
    },
    display({ bitmap, ts }) {
      if (!bitmap) return fail();
      try {
        if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
        if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
        const ctx = copy ? null : canvas.getContext("bitmaprenderer");
        if (ctx) {
          ctx.transferFromImageBitmap(bitmap);
          canvas.dataset.raster = "worker";
        } else {
          // Keep YUV conversion off the main thread even without a bitmap
          // renderer. drawImage borrows the bitmap, unlike a transfer.
          copy ??= canvas.getContext("2d");
          if (!copy) throw Error("no output canvas");
          copy.drawImage(bitmap, 0, 0);
          bitmap.close();
          canvas.dataset.raster = "worker-2d";
        }
        displayed(ts);
      } catch {
        bitmap.close();
        fail();
      }
    },
  };
  wall.members.add(tile);
  lane.users.set(id, (reply) => {
    clearTimeout(timer);
    if (!reply?.bitmap) return fail();
    wall.batch.set(tile, reply);
    wall.finish();
  });
  return { render: (frame: VideoFrame) => wall.submit(tile, frame), dispose };
}
