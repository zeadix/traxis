/**
 * 桌面取数层区间算术的单元测试：node --experimental-strip-types --test src/ipcRange.test.mts
 * 守住：大区间分几次读且拼回去一字不差；越界、空文件、后缀区间都按 HTTP 的规矩回状态码。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { IPC_CHUNK, parseRangeHeader, readRangeBy, resolveRange, splitRange } from "./ipcRange.ts";

test("普通区间、开区间、越界：状态码照 HTTP", () => {
  assert.deepEqual(resolveRange([10, 19], 100), { status: 206, from: 10, to: 19 });
  assert.deepEqual(resolveRange([90, Number.POSITIVE_INFINITY], 100), { status: 206, from: 90, to: 99 }, "开区间落在文件尾");
  assert.deepEqual(resolveRange([10, 500], 100), { status: 206, from: 10, to: 99 }, "右端越过文件尾就截到最后一字节");
  assert.deepEqual(resolveRange(null, 100), { status: 200, from: 0, to: 99 });
  assert.deepEqual(resolveRange([100, 200], 100), { status: 416, from: 100, to: 99 }, "起点在文件外");
  assert.deepEqual(resolveRange([0, Number.POSITIVE_INFINITY], 0), { status: 416, from: 0, to: -1 }, "空文件上带区间读不到");
  assert.deepEqual(resolveRange(null, 0), { status: 200, from: 0, to: -1 }, "空文件整份读是空的 200");
});

test("Range 头：标准、后缀、开区间、写坏了", () => {
  assert.deepEqual(parseRangeHeader("bytes=5-9", 100), [5, 9]);
  assert.deepEqual(parseRangeHeader("bytes=90-", 100), [90, 99]);
  assert.deepEqual(parseRangeHeader("bytes=-64", 100), [36, 99], "后缀区间：最后 64 字节");
  assert.deepEqual(parseRangeHeader("bytes=-500", 100), [0, 99], "后缀比文件还长：整个文件");
  assert.equal(parseRangeHeader("bytes=-0", 100), null);
  assert.equal(parseRangeHeader("bytes=120-130", 100), null, "起点在文件外");
  assert.equal(parseRangeHeader("bytes=-", 100), null);
  assert.equal(parseRangeHeader(undefined, 100), null);
  assert.equal(parseRangeHeader("bytes=5-9,12-20", 100), null, "多段区间不认（应用里用不到）");
});

test("切区间：每段不超过上限，首尾相接", () => {
  assert.deepEqual(splitRange(0, 99, 30), [
    [0, 29],
    [30, 59],
    [60, 89],
    [90, 99],
  ]);
  assert.deepEqual(splitRange(0, 29, 30), [[0, 29]]);
  assert.deepEqual(splitRange(5, 4, 30), []);
});

test("分段读：拼回去一字不差；底层短读（文件尾）就停", async () => {
  const data = new Uint8Array(70 * 1024 * 1024).map((_, i) => (i * 7 + (i >> 8)) & 0xff);
  const calls: [number, number][] = [];
  const read = async (offset: number, len: number) => {
    calls.push([offset, len]);
    // 模拟原生：一次最多带 IPC_CHUNK，不越过文件尾
    const n = Math.min(len, IPC_CHUNK, data.length - offset);
    return data.slice(offset, offset + n).buffer;
  };
  const whole = new Uint8Array(await readRangeBy(read, 0, data.length - 1, IPC_CHUNK));
  assert.equal(whole.length, data.length);
  assert.deepEqual([...whole.subarray(0, 1000)], [...data.subarray(0, 1000)]);
  assert.deepEqual([...whole.subarray(whole.length - 1000)], [...data.subarray(data.length - 1000)]);
  // 用抽样比完整比较（7 千万字节逐个断言太慢）
  for (let i = 0; i < whole.length; i += 997) assert.equal(whole[i], data[i], `偏移 ${i}`);
  assert.deepEqual(
    calls.map((c) => c[0]),
    [0, IPC_CHUNK, 2 * IPC_CHUNK],
  );
  assert.equal(calls[2][1], data.length - 2 * IPC_CHUNK, "最后一段只要剩下的");

  // 区间的右端越过文件尾：读到尾就停，不抛错
  const tail = new Uint8Array(await readRangeBy(read, data.length - 10, data.length + 1000, IPC_CHUNK));
  assert.deepEqual([...tail], [...data.subarray(data.length - 10)]);
  // 空文件
  assert.equal((await readRangeBy(read, 0, -1, IPC_CHUNK)).byteLength, 0);
});

import { boundedBody, checkLength, pinVersion, rangeExtent } from "./rangeResponse.ts";

test("range integrity rejects misaligned, truncated, oversize or unsafe responses", () => {
  assert.deepEqual(rangeExtent("bytes=4-7", "bytes 4-7/16"), {from:4, to:7, total:16, bytes:4});
  assert.equal(rangeExtent("bytes=-65536", "bytes 0-15/16").bytes, 16);
  assert.equal(rangeExtent("bytes=-4", "bytes 12-15/16").from, 12);
  for (const h of ["bytes 12-15/16","bytes 4-5/16","bytes 4-7/7","bytes 4-7/*","", "bytes 4-7/9007199254740992"]) {
    assert.throws(()=>rangeExtent("bytes=4-7", h));
  }
  assert.throws(()=>rangeExtent("bytes=-4","bytes 0-3/16"));
  assert.throws(()=>checkLength(2,4,4));
  assert.throws(()=>checkLength(5,4,4));
});

test("range sessions pin object size and revision and reject mixed cache slices", () => {
  const v = {};
  pinVersion(v,16,'"a"');
  pinVersion(v,16,'"a"');
  assert.throws(()=>pinVersion(v,16,'"b"'));
  assert.throws(()=>pinVersion(v,17,'"a"'));
  assert.throws(()=>pinVersion(v,16));
  pinVersion(v,16,'"a"');
});

test("bounded streaming cancels a server ignoring Range even without Content-Length", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(c){ c.enqueue(new Uint8Array(3)); },
    cancel(){ cancelled = true; },
  });
  await assert.rejects(boundedBody(body,4), /budget/);
  assert.equal(cancelled,true);
  assert.equal(body.locked,false);
  const ok = new ReadableStream<Uint8Array>({start(c){c.enqueue(Uint8Array.of(1,2));c.enqueue(Uint8Array.of(3,4));c.close();}});
  const progress:number[]=[];
  assert.deepEqual([...new Uint8Array(await boundedBody(ok,4,n=>progress.push(n)))],[1,2,3,4]);
  assert.deepEqual(progress,[2,2]);
});

import { RangeLoader } from "./rangeLoader.ts";
import { xFetch } from "./xfetch.ts";

test("independent HTTP ranges bypass the browser HTTP cache lock without changing plain GETs", async () => {
  const original = globalThis.fetch;
  const requests: RequestInit[] = [];
  globalThis.fetch = async (_url, init = {}) => {
    requests.push(init);
    return new Response(Uint8Array.of(1));
  };
  try {
    const url = "https://example.invalid/camera.xvp";
    await Promise.all(["bytes=-1", "bytes=0-0"].map(Range => xFetch(url, {headers:{Range}})));
    await xFetch("https://example.invalid/index.bin");
    assert.deepEqual(requests.map(r=>r.cache), ["no-store", "no-store", undefined]);
    assert.deepEqual(requests.map(r=>new Headers(r.headers).get("range")), ["bytes=-1", "bytes=0-0", null]);
  } finally {
    globalThis.fetch = original;
  }
});

test("range loader validates offsets, counts bytes once, pins ETag across requests", async () => {
  const orig = globalThis.fetch;
  const responses = [
    new Response(Uint8Array.of(12,13,14,15),{status:206,headers:{"Content-Range":"bytes 12-15/16",ETag:'"a"'}}),
    new Response(Uint8Array.of(4,5),{status:206,headers:{"Content-Range":"bytes 4-7/16",ETag:'"a"'}}),
    new Response(Uint8Array.of(4,5,6,7),{status:206,headers:{"Content-Range":"bytes 4-7/16",ETag:'"a"'}}),
    new Response(Uint8Array.of(8,9),{status:206,headers:{"Content-Range":"bytes 8-9/16",ETag:'"b"'}}),
    new Response(Uint8Array.of(0,1,2,3,4),{status:200}),
  ];
  globalThis.fetch=async()=>responses.shift()!;
  try {
    const url="https://example.invalid", loader=new RangeLoader(url);
    await assert.rejects(loader.request("r","pack",4,7),/ranges differ/);
    await assert.rejects(loader.request("r","pack",4,7),/Incomplete/);
    const [a,b]=await Promise.all([loader.request("r","pack",4,5),loader.request("r","pack",7,7)]);
    assert.deepEqual([...a,...b],[4,5,7]);
    assert.equal(loader.getStats().bytes,4);
    assert.equal(loader.getStats().usefulBytes,3);
    await assert.rejects(loader.request("r","pack",8,9),/changed/);
    assert.equal(loader.getStats().bytes,4);
    const res=await xFetch(url,{headers:{Range:"bytes=1-2"},maxBytes:4});
    await assert.rejects(res.arrayBuffer(),/budget/);
  } finally {
    globalThis.fetch=orig;
  }
});

import { cachedBytes, recordCachedRange } from "./cacheLayer.ts";

test("cold readers share one cache scan and validate ranges written later by the frame worker", async () => {
  const base = "https://example.invalid/shared.xvp";
  const key = base + "?xv-range=0-15";
  const original = Object.getOwnPropertyDescriptor(globalThis, "caches");
  const originalFetch = globalThis.fetch;
  const version = { total:16, validator:'"a"' };
  let scans = 0;
  let network = 0;
  let revision = version.validator;
  const store = {
    async keys(url: string, options: CacheQueryOptions) {
      ++scans;
      assert.equal(url, base);
      assert.equal(options.ignoreSearch, true);
      await Promise.resolve();
      // The underlying enumeration started just before a cross-thread write.
      recordCachedRange(base, key);
      return [];
    },
    async match(url: string) {
      if (url !== key) return undefined;
      return new Response(Uint8Array.from({length:16}, (_, i) => i), {headers:{
        "x-xv-status":"206", "x-xv-total":"16", "x-xv-content-range":"bytes 0-15/16", "x-xv-validator":revision,
      }});
    },
  };
  Object.defineProperty(globalThis, "caches", {configurable:true, value:{open:async()=>store}});
  globalThis.fetch = async () => { ++network; throw new Error("Unexpected network read"); };
  try {
    const read = async (from:number) => {
      const response = await cachedBytes(base,{version,headers:{Range:"bytes="+from+"-"+(from+2)}});
      assert.equal(response?.networkBytes, 0);
      return [...new Uint8Array(await response!.arrayBuffer())];
    };
    assert.deepEqual(await Promise.all([read(0), read(5), read(13)]), [[0,1,2],[5,6,7],[13,14,15]]);
    revision = '"b"';
    await assert.rejects(read(2), /changed/);
    assert.equal(scans, 1);
    assert.equal(network, 0);
  } finally {
    if (original) Object.defineProperty(globalThis, "caches", original);
    else Reflect.deleteProperty(globalThis, "caches");
    globalThis.fetch = originalFetch;
  }
});

test("concurrent stale cache misses do not evict a different healthy span", async () => {
  const base = "https://example.invalid/evicted.xvp";
  const stale = base + "?xv-range=0-7", hot = base + "?xv-range=8-15";
  const original = Object.getOwnPropertyDescriptor(globalThis, "caches");
  const originalFetch = globalThis.fetch;
  let misses = 0, network = 0;
  const store = {
    async keys() { return [{url:stale}, {url:hot}]; },
    async match(url:string) {
      if (url === stale) {
        ++misses;
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      if (url !== hot) return undefined;
      return new Response(Uint8Array.from({length:8}, (_, i) => i+8), {headers:{
        "x-xv-status":"206", "x-xv-total":"8", "x-xv-content-range":"bytes 8-15/16",
      }});
    },
  };
  Object.defineProperty(globalThis, "caches", {configurable:true, value:{open:async()=>store}});
  globalThis.fetch = async () => { ++network; return new Response(null,{status:404}); };
  try {
    const read = (Range:string) => cachedBytes(base,{headers:{Range}});
    await Promise.all([read("bytes=0-2"), read("bytes=2-4")]);
    assert.equal(misses, 2);
    const hit = await read("bytes=9-10");
    assert.equal(hit?.networkBytes, 0);
    assert.deepEqual([...new Uint8Array(await hit!.arrayBuffer())], [9,10]);
    assert.equal(network, 2);
  } finally {
    if (original) Object.defineProperty(globalThis, "caches", original);
    else Reflect.deleteProperty(globalThis, "caches");
    globalThis.fetch = originalFetch;
  }
});

test("range retry is bounded, abortable and respects server backoff", async () => {
  const orig=globalThis.fetch;
  let calls=0;
  const url="https://example.invalid/stream.xvp";
  const request={headers:{Range:"bytes=3-4"}};
  try {
    globalThis.fetch=async(_url,opts)=>{
      assert.equal(new Headers(opts?.headers).get("range"),request.headers.Range);
      if (++calls===1) throw new TypeError("disconnected");
      return new Response(Uint8Array.of(8,9),{status:206,headers:{"Content-Range":"bytes 3-4/16"}});
    };
    const resp=await xFetch(url,request);
    assert.deepEqual([...new Uint8Array(await resp.arrayBuffer())],[8,9]);
    assert.equal(calls,2);
    globalThis.fetch=async()=>{calls++;return new Response(null,{status:503});};
    assert.equal((await xFetch(url,request)).status,503);
    assert.equal(calls,4);
    const controller=new AbortController();
    const pending=xFetch(url,{...request,signal:controller.signal});
    setTimeout(()=>controller.abort(),10);
    await assert.rejects(pending,{name:"AbortError"});
    assert.equal(calls,5);
    globalThis.fetch=async()=>{calls++;return new Response(null,{status:503,headers:{"Retry-After":"30"}});};
    assert.equal((await xFetch(url,request)).status,503);
    assert.equal(calls,6);
  } finally {globalThis.fetch=orig;}
});

test("direct streamed reads reject truncation without padding",async()=>{
  const stream=()=>new ReadableStream<Uint8Array>({start(c){c.enqueue(Uint8Array.of(7));c.enqueue(Uint8Array.of(8));c.close();}});
  assert.deepEqual([...new Uint8Array(await boundedBody(stream(),2,undefined,2))],[7,8]);
  await assert.rejects(boundedBody(stream(),3,undefined,3),/Incomplete/);
});

test("a broken range resumes exactly once at the first missing byte, only on the same strong ETag", async () => {
  const orig=globalThis.fetch;
  try {
    for(const mode of ["ok","closed","weak","changed","size","short","whole","aborted"]) {
      const signal=new AbortController();
      const progress:number[]=[];
      let calls=0;
      globalThis.fetch=async(_url,opts)=>{
        const headers=new Headers(opts?.headers);
        if(++calls===1) return new Response(new ReadableStream({
          start(c){c.enqueue(Uint8Array.of(4,5));},
          pull(c){if(mode==="closed") c.close();else c.error(new TypeError("disconnected"));}
        }),{status:206,headers:{"Content-Range":"bytes 4-7/8",etag:mode==="weak"?'W/"v"':'"v"'}});
        assert.equal(headers.get("range"),"bytes=6-7");
        assert.equal(headers.get("if-range"),'"v"');
        return new Response(mode==="short"?Uint8Array.of(6):Uint8Array.of(6,7),{
          status:mode==="whole"?200:206,headers:{etag:mode==="changed"?'"x"':'"v"',
            "Content-Range":mode==="size"?"bytes 6-7/9":"bytes 6-7/8"}});
      };
      const version={};
      const response=await xFetch("https://example.invalid/test",{headers:{Range:"bytes=-4"},version,
        signal:signal.signal,onProgress(n){progress.push(n);if(mode==="aborted")signal.abort();}});
      if(mode==="ok") {
        assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[4,5,6,7]);
        assert.deepEqual(progress,[2,2]);
        assert.deepEqual(version,{total:8,validator:'"v"'});
      } else {
        await assert.rejects(response.arrayBuffer());
        assert.deepEqual(version,{});
      }
      assert.equal(calls,mode==="weak"||mode==="closed"||mode==="aborted"?1:2,mode);
    }
  } finally {globalThis.fetch=orig;}
});

test("100 GB bundle shares active subranges and detaches a stalled seek even if transport ignores abort", async () => {
  const original = globalThis.fetch;
  const base = 100_000_000_000 - 100;
  const loader = new RangeLoader("", () => ({url:"https://example.invalid/test",offset:base,len:100}));
  const calls: string[] = [];
  const releases: (() => void)[] = [];
  const started = [Promise.withResolvers<void>(),Promise.withResolvers<void>()];
  globalThis.fetch = async (_, opts) => {
    const range = new Headers(opts?.headers).get("range")!;
    const i = calls.push(range)-1;
    started[i].resolve();
    await new Promise<void>(resolve => releases.push(resolve));
    return new Response(Uint8Array.of(1,2,3,4),{status:206,headers:{"Content-Range":range.replace("="," ")+"/100000000000"}});
  };
  try {
    const old = loader.request("old","p",0,3);
    await started[0].promise;
    loader.cancelGroup("old");
    assert.equal((await old).length,0);
    const fresh = loader.request("new","p",96,99);
    await started[1].promise;
    releases[0]();
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal(loader.inflight("p")?.tag, "new");
    const sub = loader.request("new","p",97,98);
    releases[1]();
    assert.deepEqual([...(await fresh)], [1,2,3,4]);
    assert.deepEqual([...(await sub)], [2,3]);
    assert.deepEqual(calls, ["bytes=99999999900-99999999903","bytes=99999999996-99999999999"]);
    assert.equal(loader.getStats().usefulBytes,4);
    await assert.rejects(loader.request("bad","p",99,100), RangeError);
    await assert.rejects(loader.request("bad","p",0,Number.MAX_SAFE_INTEGER), RangeError);
  } finally { releases.forEach(done=>done()); globalThis.fetch = original; }
});
