import { sparse } from "../e2e/lib/indexed-mcap.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readMcapWindow, readLocalBytes, MissingIndex } from "./remoteMcap.ts";

const read = (signal = new AbortController().signal) =>
  readMcapWindow("https://example.invalid/a.mcap", { index: 0 }, signal);
test("A server ignoring Range is cancelled without reading the body", async (t) => {
  let cancelled = false;
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        new ReadableStream({
          cancel() {
            cancelled = true;
          },
        }),
      ),
  );
  await assert.rejects(read(), /206/);
  assert.equal(cancelled, true);
});
test("Changing ETag aborts before the summary", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_, init) => {
    calls++;
    const second = calls === 2;
    assert.equal(init.headers.get("If-Range"), second ? '"A"' : null);
    const header = new Uint8Array([137,77,67,65,80,48,13,10,1,8,0,0,0,0,0,0,0]);
    return new Response(second ? new Uint8Array(37) : header, {
      status: 206,
      headers: {
        "Content-Range": second ? "bytes 63-99/100" : "bytes 0-16/100",
        ETag: second ? '"B"' : '"A"',
      },
    });
  });
  await assert.rejects(read(), /206/);
  assert.equal(calls, 2);
});
test("Wrong offsets and oversized responses fail closed", async (t) => {
  let offset = 1;
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(new Uint8Array(18), {
        status: 206,
        headers: { "Content-Range": "bytes " + offset + "-" + (16 + offset) + "/200" },
      }),
  );
  await assert.rejects(read(), /206/);
  offset = 0;
  await assert.rejects(read(), /Invalid MCAP/);
});
test("Source changes cancel before making a request", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected");
  });
  await assert.rejects(read(AbortSignal.abort()), { name: "AbortError" });
  assert.equal(fetch.mock.callCount(), 0);
});

test("local reads cancel the active byte stream", async () => {
  const c = new AbortController();
  let stopped = false;
  const blob = {
    size: 20,
    stream: () => new ReadableStream({
      start(controller) {controller.enqueue(new Uint8Array(4));},
      cancel() {stopped = true;},
    }),
  } as Blob;
  await assert.rejects(readLocalBytes(blob,c.signal, n => {
    assert.equal(n,4);
    c.abort();
  }), {name:"AbortError"});
  assert.ok(stopped);
});

test("empty or malformed files never trigger a full file fallback", async () => {
  const signal = new AbortController().signal;
  for (const size of [0,16,54,2048]) {
    const file = new File([new Uint8Array(size)],"invalid.mcap");
    await assert.rejects(readMcapWindow(file,{index:0},signal), error =>
      error instanceof Error && !(error instanceof MissingIndex));
  }
});

test("paged local summary handles split headers, reports exact bytes and reuses only the same File", async () => {
  const parts: BlobPart[] = [];
  sparse(30000, (head: Buffer, tail: Buffer, offset: number) => {
    const start = Number(tail.readBigUInt64LE(tail.length - 37 + 9)) - offset;
    // Only the first three bytes of Channel fit on the first summary page.
    const extension = Buffer.alloc(1024 * 1024 - 3);
    extension[0] = 129;
    extension.writeBigUInt64LE(BigInt(extension.length - 9), 1);
    parts.push(head, new Uint8Array(offset - head.length), tail.subarray(0, start), extension, tail.subarray(start));
  });
  const file = new File(parts, "indexed.mcap");
  const signal = new AbortController().signal;
  let last = 0;
  let total: number | undefined;
  const { info } = await readMcapWindow(file, { seconds: 127.5 }, signal, false, (_, n, planned) => {
    assert.ok(n >= last);
    last = n;
    total = planned;
  });
  assert.equal(info.first, 128);
  assert.equal(info.total, 130);
  assert.equal(last, info.received);
  assert.equal(total, last);
  assert.ok(last > 1024 * 1024);
  const cached = await readMcapWindow(file, { index: 128 }, signal);
  assert.ok(cached.info.received < 1024);
  const prefetched = await readMcapWindow(file, { index: 128 }, signal, true);
  assert.deepEqual(prefetched.bytes, cached.bytes);
  assert.ok(prefetched.info.received < cached.info.received);
  const other = new File(parts, file.name, { lastModified: file.lastModified });
  const reopened = await readMcapWindow(other, { index: 128 }, signal);
  assert.equal(reopened.info.received, last);
});

import {selectLog} from "./pro/formats/extensions.ts";
import {SequenceError} from "./mcapSequence.ts";

// Vary channel and timestamps in the generated index and messages.
function segment(seconds: number, topic = "/speed") {
  const bytes = Buffer.alloc(30000);
  sparse(bytes.length, (head: Buffer, tail: Buffer, offset: number) => {
    head.copy(bytes);
    tail.copy(bytes, offset);
  },seconds,topic);
  return new File([bytes], seconds + ".mcap");
}
test("MCAP selection builds a shared clock in recording order, including cross-file seek and rewind", async () => {
  const early = segment(0), late = segment(130);
  const file = selectLog([late, early])!.file;
  const signal = new AbortController().signal;
  const first = await readMcapWindow(file, {seconds: 0}, signal);
  assert.equal(first.info.total, 260);
  assert.equal(first.info.duration, 259);
  assert.equal(first.info.originNs, 1_700_000_000_000_000_000);
  assert.equal(first.info.sourceSize, early.size + late.size);
  const span = await readMcapWindow(file, {index: 128}, signal, true);
  assert.equal(span.info.next, 192);
  assert.equal(span.info.nextNs - first.info.originNs, 192e9);
  assert.ok(Buffer.from(span.bytes).indexOf('{"speed":129}') < Buffer.from(span.bytes).indexOf('{"speed":0}'));
  const end = await readMcapWindow(file, {seconds:259}, signal);
  assert.equal(end.info.first, 259);
  const before = await readMcapWindow(file, {index:130,backward:true}, signal);
  assert.equal(before.info.first, 67);
  assert.equal(before.info.to, 130);
  const replay = await readMcapWindow(file, {index:0}, signal);
  assert.deepEqual(replay.bytes, first.bytes);
});
test("incompatible or overlapping MCAP segments and cancelled reads never expose a partial recording", async () => {
  const a = segment(0);
  for (const [other, code] of [[segment(129), "overlap"], [segment(130, "/power"), "incompatible"]] as const) {
    const f = selectLog([a,other])!.file;
    await assert.rejects(readMcapWindow(f,{index:0},new AbortController().signal),
      err => err instanceof SequenceError && err.code === code);
  }
  const controller = new AbortController();
  await assert.rejects(readMcapWindow(selectLog([a, segment(130)])!.file,{index:0},controller.signal,false,
    () => controller.abort()), {name:"AbortError"});
  assert.equal(selectLog([a,new File([], "other.bag")]),undefined);
});

import {mcapParts} from "./mcapSequence.ts";
test("a different picker order retains the same composite metadata for layouts and annotations",()=>{
  const a=segment(0), b=segment(130);
  const one=selectLog([a,b])!.file;
  const two=selectLog([b,a])!.file;
  assert.equal(one.name,two.name);
  assert.deepEqual(mcapParts(one),mcapParts(two));
  assert.equal(mcapParts(one)?.[0],mcapParts(two)?.[0]);
});
