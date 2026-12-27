// Exercise actual ownership transfers and failures without loading a video codec.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const url = new URL("/test-frame-source", process.env.APP_URL ?? "http://localhost:5183").href;
  await page.route(url, route => route.fulfill({ contentType:"text/html", body:"<!doctype html>" }));
  await page.goto(url);
  const result = await page.evaluate(async () => {
    const { createFrameSource, WorkerFrameSource } = await import("/src/frame-source.ts");
    const unhandled = [], inits = [], reads = [], workers = [];
    window.addEventListener("unhandledrejection", e => unhandled.push(String(e.reason)));
    const { loadXvModule, compiledReader } = await import("/src/wasm.ts");
    const originalFetch = window.fetch.bind(window), shared = [];
    let wasmReads = 0, failClone = true;
    window.fetch = async (url, init) => {
      if (!new URL(url, location.href).pathname.endsWith("/xv_wasm_bg.wasm"))
        return originalFetch(url, init);
      if (++wasmReads === 1) return new Response("", {status:503});
      // Desktop webviews can serve local files with a generic MIME type.
      const response = await originalFetch(url, init);
      return new Response(await response.arrayBuffer(), {headers:{"Content-Type":"application/octet-stream"}});
    };
    await loadXvModule().then(
      () => { throw Error("Failed WASM fetch unexpectedly succeeded"); },
      err => { if (!String(err).includes("503") || compiledReader()) throw err; },
    );
    const [first, second] = await Promise.all([loadXvModule(), loadXvModule()]);
    if (first !== second || wasmReads !== 2 || !(compiledReader() instanceof WebAssembly.Module))
      throw Error("Failed to retry or deduplicate WASM reader");
    window.Worker = class {
      terminations = 0;
      constructor() { workers.push(this); }
      postMessage(data, transfer = []) {
        if (this.terminations) throw Error("post after termination");
        if (data.op === "init" && data.compiled && failClone) {
          failClone = false;
          throw new DOMException("Cannot clone module", "DataCloneError");
        }
        const copy = structuredClone(data, {transfer});
        if (data.op !== "init") return; // Deliberately leave RPCs pending until shutdown.
        shared.push(copy.compiled instanceof WebAssembly.Module);
        inits.push([...copy.indexBytes]);
        queueMicrotask(() => this.onmessage({data:{id:data.id,ok:true}}));
      }
      terminate() { ++this.terminations; }
    };
    const body = () => Uint8Array.of(1,2,3);
    window.fetch = async (url, init) => {
      const range = new Headers(init?.headers).get("range");
      reads.push([String(url), range]);
      return new Response(body(),range ? {status:206,headers:{"Content-Range":"bytes 4-6/10"}} : {});
    };
    const info = {videoTracks:[{id:0}]};
    const dir = "/v1/files/test";
    const archive = dir + ".xvp";
    const idle = {indexBytes:body()};
    await createFrameSource({}, dir, {videoTracks:[]}, idle, false);
    for (const base of [dir, archive]) {
      const pkg = {indexBytes:body()};
      if (base === archive) pkg.bundleEntries = [{name:"index.bin", offset:4, len:3}];
      const open = () => createFrameSource({}, base, info, pkg, false);
      const sources = await Promise.all([open(), open()]);
      for (const source of sources) {
        if (!(source instanceof WorkerFrameSource)) throw Error("Failed to reuse index");
        source.dispose();
      }
      if (pkg.indexBytes) throw Error("Index still retained");
    }

    for (const event of ["dispose", "error", "messageerror"]) {
      const source = new WorkerFrameSource(dir, info, false);
      const worker = workers.at(-1);
      await source.workerRpc("invalid", {value:()=>{}}).then(
        () => { throw Error("Invalid clone succeeded"); },
        err => { if (err.name !== "DataCloneError" || source.pending.size) throw err; },
      );
      source.setKeyframesOnly(true);
      source.setSpeed(2);
      const frame = source.video_frame_packet(0,0);
      const pending = Promise.allSettled([frame,source.workerRpc("probe")]);
      if (event === "dispose") source.dispose();
      else worker["on"+event]({message:"simulated failure"});
      source.setSpeed(1);
      source.setKeyframesOnly(false);
      const settled = await Promise.race([
        Promise.all([pending, Promise.allSettled([source.workerRpc("closed")])]),
        new Promise((_, reject) => setTimeout(() => reject(Error("RPC hung after shutdown")), 1000)),
      ]);
      if (settled.flat().some(r=>r.status!=="rejected") || source.pending.size || source.packets.size)
        throw Error("RPC cleanup failed");
      source.dispose();
      if (worker.terminations !== 1 || worker.onmessage || worker.onerror || worker.onmessageerror)
        throw Error("Worker cleanup failed");
    }
    await new Promise(resolve => setTimeout(resolve, 40));
    return {idleReleased:!idle.indexBytes, reads, inits, unhandled, shared};
  });
  assert.equal(result.idleReleased, true);
  assert.deepEqual(result.shared, [false, true, true, true]);
  assert.deepEqual(result.inits, Array.from({length:4}, () => [1,2,3]));
  assert.deepEqual(result.reads, [["/v1/files/test/index.bin",null],["/v1/files/test.xvp","bytes=4-6"]]);
  assert.deepEqual(result.unhandled, []);
} finally {
  await browser.close();
}
