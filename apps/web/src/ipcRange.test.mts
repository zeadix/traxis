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
