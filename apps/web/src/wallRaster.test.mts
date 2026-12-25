import assert from "node:assert/strict";
import { test } from "node:test";
import { directRaster } from "./videoPixels.ts";
import { wallRaster } from "./wallRaster.ts";
import { ImageSwap } from "./imageFetch.ts";

test("image replacement waits for decode, discards late frames and releases every URL once", async (t) => {
  const decodes: PromiseWithResolvers<void>[] = [];
  const published: string[] = [], released: string[] = [];
  const cancelled: string[] = [];
  const original = globalThis.Image;
  Object.assign(globalThis, {Image:class {
    src = "";
    removeAttribute(key: string) {
      assert.equal(key, "src");
      assert.ok(!released.includes(this.src), "cancel the pending fetch before revoking its URL");
      cancelled.push(this.src);
      this.src = "";
    }
    decode() {
      const request = Promise.withResolvers<void>();
      decodes.push(request);
      return request.promise;
    }
  }});
  t.after(()=>{ globalThis.Image = original; });
  t.mock.method(URL,"createObjectURL",()=>"blob:"+decodes.length);
  t.mock.method(URL,"revokeObjectURL",(url:string)=>released.push(url));
  const swap = new ImageSwap();
  let failures = 0;
  const show = () => swap.show({
    bytes:new Uint8Array([1]), info:{channel:1, topic:"/image",t:1,frameId:"",format:"jpeg",
      size:1,width:1,height:1,pixelEncoding:null}
  },url=>published.push(url),()=>{failures++;});
  show();
  assert.deepEqual(published,[]);
  decodes[0].resolve();
  await Promise.resolve();
  show();
  show();
  decodes[1].resolve();
  await Promise.resolve();
  assert.deepEqual(published,["blob:0"]);
  assert.deepEqual(released,["blob:1"]);
  decodes[2].resolve();
  await Promise.resolve();
  assert.deepEqual(released,["blob:1","blob:0"]);
  show();
  decodes[3].reject(new Error("decode"));
  await Promise.resolve();
  assert.equal(failures,1);
  show();
  swap.clear();
  swap.clear();
  decodes[4].resolve();
  await Promise.resolve();
  assert.deepEqual(published,["blob:0","blob:2"]);
  assert.deepEqual(cancelled, ["blob:1", "blob:4"]);
  assert.deepEqual(released.sort(),["blob:0","blob:1","blob:2","blob:3","blob:4"]);
});

// Isolated Node test process, synchronous mock of the worker message boundary.
const ticks = new Map<number, () => void>();
const sent: { ts: number; done: (success?: boolean) => void }[] = [];
const closed: number[] = [];
let seq = 0,
  live = 0;
class FakeWorker {
  onmessage!: (r: unknown) => void;
  constructor() {
    live++;
  }
  terminate() {
    live--;
  }
  postMessage({ id, frame }: { id: number; frame: VideoFrame }) {
    const ts = frame.timestamp;
    sent.push({
      ts,
      done: (success = true) =>
        this.onmessage({
          data: {
            id,
            ts,
            bitmap: success
              ? {
                  width: 1920,
                  height: 1080,
                  close: () => closed.push(ts),
                }
              : undefined,
          },
        }),
    });
  }
}
Object.assign(globalThis, {
  Worker: FakeWorker,
  window: globalThis,
  requestAnimationFrame: (fn: () => void) => {
    ticks.set(++seq, fn);
    return seq;
  },
  cancelAnimationFrame: (n: number) => ticks.delete(n),
});
function flush() {
  const next = [...ticks.values()];
  ticks.clear();
  for (const cb of next) cb();
  return sent.splice(0);
}
const frame = (timestamp: number) => ({ timestamp, close: () => closed.push(timestamp) }) as VideoFrame;
function output(owner: object, log: number[]) {
  const canvas = { dataset: {}, getContext: () => ({ transferFromImageBitmap() {} }) } as unknown as HTMLCanvasElement;
  return wallRaster(
    owner,
    canvas,
    (t) => log.push(t),
    () => log.push(-1),
  );
}
test("coalesces superseded frames and presents a batch only after all replies", () => {
  const wall = {},
    log: number[] = [];
  const a = output(wall, log),
    b = output(wall, log);
  a.render(frame(10));
  a.render(frame(11));
  b.render(frame(12));
  const batch = flush();
  assert.deepEqual(
    batch.map((item) => item.ts),
    [11, 12],
  );
  batch[1].done();
  assert.deepEqual(log, []);
  a.render(frame(13));
  a.render(frame(14));
  assert.deepEqual(flush(), []);
  batch[0].done();
  assert.deepEqual(log, [11, 12]);
  flush()[0].done();
  assert.deepEqual(log, [11, 12, 14]);
  assert.deepEqual(closed, [10, 13]);
  a.dispose();
  b.dispose();
  assert.equal(live, 0);
});
test("unmount and failed transfer release a blocked batch and discard late replies", () => {
  const wall = {},
    log: number[] = [];
  const a = output(wall, log),
    b = output(wall, log);
  a.render(frame(20));
  b.render(frame(21));
  const [x, y] = flush();
  x.done();
  b.dispose();
  assert.deepEqual(log, [20]);
  y.done();
  assert.equal(closed.at(-1), 21);
  a.render(frame(22));
  flush()[0].done(false);
  assert.deepEqual(log, [20, -1]);
  assert.equal(live, 0);
  assert.equal(ticks.size, 0);
});
test("independent sources never wait for one another", () => {
  const log: number[] = [];
  const a = output({}, log),
    b = output({}, log);
  a.render(frame(30));
  b.render(frame(31));
  const [, y] = flush();
  y.done();
  assert.deepEqual(log, [31]);
  b.render(frame(32));
  a.dispose();
  b.dispose();
  assert.equal(closed.at(-1), 32);
  assert.equal(live, 0);
  assert.deepEqual(flush(), []);
});

test("complete wall dispatches without an extra repaint; a missing camera cannot starve peers", () => {
  const owner = {},
    log: number[] = [];
  const a = output(owner, log),
    b = output(owner, log);
  a.render(frame(40));
  assert.equal(sent.length, 0);
  b.render(frame(40));
  assert.equal(sent.length, 2);
  assert.equal(ticks.size, 0);
  for (const request of flush()) request.done();
  a.render(frame(41));
  flush()[0].done();
  assert.deepEqual(log, [40, 40, 41]);
  a.dispose();
  b.dispose();
  assert.equal(live, 0);
});

test("worker reuses its one surface, expires it and handles unsupported pixel layouts", async () => {
  const responses: { scratchBytes: number; bitmap: { source: unknown } }[] = [];
  let expire: () => void;
  let delay = 0;
  const oldTimeout = globalThis.setTimeout;
  const worker = { postMessage: (r: (typeof responses)[number]) => responses.push(r) };
  class Surface {
    width: number;
    height: number;
    data: Uint8ClampedArray;
    constructor(w: number, h: number) {
      this.width = w;
      this.height = h;
      this.data = new Uint8ClampedArray(w * h * 4);
    }
  }
  Object.assign(globalThis, {
    self: worker,
    ImageData: Surface,
    createImageBitmap: async (source: unknown) => ({ source }),
  });
  await import("./wallRaster.worker.ts");
  try {
    Object.assign(globalThis, {
      setTimeout: (cb: () => void, ms: number) => {
        expire = cb;
        delay = ms;
        return 1;
      },
    });
    let copies = 0,
      closes = 0;
    const run = async (options: object = {}) => {
      const input = {
        timestamp: 42,
        displayWidth: 8,
        displayHeight: 4,
        visibleRect: { width: 8, height: 4 },
        format: "I420",
        colorSpace: { transfer: "bt709" },
        close() {
          closes++;
        },
        async copyTo() {
          copies++;
          return [{ offset: 0, stride: 32 }];
        },
        ...options,
      };
      await (worker as any).onmessage({ data: { id: 1, frame: input } });
      return { input, reply: responses.at(-1)! };
    };
    const a = await run(),
      b = await run();
    assert.equal(a.reply.scratchBytes, 128);
    assert.equal(a.reply.bitmap.source, b.reply.bitmap.source);
    assert.equal(delay, 2000);
    expire!();
    const c = await run();
    assert.notEqual(c.reply.bitmap.source, a.reply.bitmap.source);
    for (const opts of [
      { rotation: 90 },
      { flip: true },
      { format: "I420P10" },
      { colorSpace: { transfer: "pq" } },
      { displayWidth: 4096, displayHeight: 2160 },
      { visibleRect: { width: 6, height: 4 } },
    ]) {
      const { reply, input } = await run(opts);
      assert.equal(reply.bitmap.source, input);
    }
    assert.equal(copies, 3);
    const bad = await run({
      copyTo: async () => [
        { offset: 0, stride: 8 },
        { offset: 32, stride: 4 },
      ],
    });
    assert.equal(bad.reply.bitmap.source, bad.input);
    assert.equal(bad.reply.scratchBytes, 0);
    const last = await run();
    assert.equal(last.reply.bitmap.source, last.input);
    assert.equal(closes, responses.length);
    assert.equal(copies, 3);
  } finally {
    globalThis.setTimeout = oldTimeout;
  }
});

test("missing bitmap renderer reuses the 2D canvas and releases every borrowed bitmap", () => {
  const log:number[] = [];
  const types:string[] = [];
  let throws = false;
  const canvas = {
    dataset:{raster:""},
    getContext(type:string) {
      types.push(type);
      return type === "2d" ? {drawImage() {if (throws) throw Error("draw failed");}} : null;
    },
  };
  const raster = wallRaster({}, canvas as unknown as HTMLCanvasElement, ts => log.push(ts), () => log.push(-1));
  const offset = closed.length;
  for (const ts of [501,502,503]) {
    throws = ts === 503;
    raster.render(frame(ts));
    flush()[0].done();
  }
  assert.deepEqual(types, ["bitmaprenderer","2d"]);
  assert.deepEqual(log, [501,502,-1]);
  assert.deepEqual(closed.slice(offset), [501,502,503]);
  assert.equal(canvas.dataset.raster, "worker-2d");
  raster.dispose();
  assert.equal(live, 0);
});

test("direct fallback handles a resize, late copy, native draw failure and unmount", async () => {
  const previous = globalThis.ImageData;
  Object.assign(globalThis, {ImageData: class {data=new Uint8ClampedArray(16);}});
  const log: (string|number)[] = [];
  let rejectDraw = false;
  const ctx = {
    canvas:{width:0,height:0,dataset:{raster:""}},
    putImageData() {log.push("copy");},
    drawImage() {if (rejectDraw) throw Error("draw failed"); log.push("native");},
  };
  const raster = directRaster(ctx as unknown as CanvasRenderingContext2D, t=>log.push(t), () => log.push("error"));
  const closed:number[] = [];
  const gate = Promise.withResolvers<void>();
  const input = (timestamp:number, width=2, wait=false) => ({
    timestamp, displayWidth:width, displayHeight:2, visibleRect:{width,height:2},
    format:"I420",colorSpace:{transfer:"bt709"},
    async copyTo() {
      if (wait) await gate.promise;
      return [{offset:0,stride:width*4}];
    },
    close(){closed.push(timestamp);},
  }) as unknown as VideoFrame;
  try {
    await raster.render(input(1));
    const late = raster.render(input(2,2,true));
    await raster.render(input(3,4));
    gate.resolve();
    await late;
    assert.equal(ctx.canvas.width,4);
    assert.deepEqual(log, ["copy",1,"native",3]);
    rejectDraw = true;
    const bad = input(4);
    Object.assign(bad,{format:"I420P10"});
    await raster.render(bad);
    const pending = raster.render(input(5));
    raster.dispose();
    await pending;
    await raster.render(input(6));
    assert.deepEqual(log, ["copy",1,"native",3,"error"]);
    assert.deepEqual(closed,[1,3,2,4,5,6]);
  } finally {
    raster.dispose();
    Object.assign(globalThis, {ImageData:previous});
  }
});
