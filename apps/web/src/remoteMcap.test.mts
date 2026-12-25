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
