// 抽稀的边界：画布宽度不是正数时必须原样返回（曾经 bucket 为负、循环出不去，整个主线程卡死）
import assert from "node:assert/strict";
import { test } from "node:test";
import { SeriesEnvelope, plotEnvelope, seriesPath } from "./seriesEnvelope.ts";
import { downsample, isPointValue, WindowSeries } from "./seriesValues.ts";

test("cursor-only redraws reuse geometry, preserving gaps, isolated points and changed axes", () => {
  class Path {
    ops: number[][] = [];
    moveTo(x:number,y:number) { this.ops.push([0,x,y]); }
    lineTo(x:number,y:number) { this.ops.push([1,x,y]); }
    arc(x:number,y:number) { this.ops.push([2,x,y]); }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis,"Path2D");
  Object.defineProperty(globalThis,"Path2D",{configurable:true,value:Path});
  try {
    const bounds={left:1,top:2,width:100,height:40,start:0,end:4,lo:0,hi:4};
    const samples={t:[0,1,2,3,4],v:[0,2,null,4,3]};
    const path=seriesPath(samples,bounds);
    assert.deepEqual((path as unknown as Path).ops,[[0,1,42],[1,26,22],[0,76,2],[1,101,12]]);
    assert.equal(seriesPath(samples,{...bounds}),path);
    for (const key of Object.keys(bounds) as (keyof typeof bounds)[]) {
      const prev=seriesPath(samples,bounds);
      assert.notEqual(seriesPath(samples,{...bounds,[key]:bounds[key]+1}),prev);
    }
    assert.notEqual(seriesPath(samples,bounds),seriesPath({...samples},bounds));
    assert.deepEqual((seriesPath({t:[2],v:[2]},bounds) as unknown as Path).ops,[[2,51,22],[0,51,22]]);
    assert.deepEqual((seriesPath({t:[],v:[]},bounds) as unknown as Path).ops,[]);
  } finally {
    if (original) Object.defineProperty(globalThis,"Path2D",original);
    else Reflect.deleteProperty(globalThis,"Path2D");
  }
});

test("continuous windows preserve sparse samples, gaps and equal timestamps without inventing points", () => {
  const empty = () => ({times:[], values:[]});
  const first = new WindowSeries();
  const a = first.read(7,"speed","",()=>({times:[1,3,4],values:[2,null,6]}));
  assert.equal(first.read(7,"speed","",()=>assert.fail("duplicate read")),a);
  const gap = new WindowSeries(first);
  assert.equal(gap.read(7,"speed","",empty),a);
  assert.deepEqual(gap.read(7,"speed","filtered",empty).times,[]);
  assert.deepEqual(gap.read(7,"alt","",empty).times,[]);
  assert.deepEqual(gap.read(8,"speed","",empty).times,[]);
  const next = new WindowSeries(gap);
  assert.throws(()=>next.read(7,"speed","",()=>{throw new Error("bad block");}),/bad block/);
  assert.deepEqual(next.read(7,"speed","",()=>({times:[2,4],values:[1,3]})),{
    times:[1,2,3,4,4], values:[2,1,null,6,3], count:5, min:1, max:6, mean:3
  });
  assert.deepEqual(new WindowSeries().read(7,"speed","",empty).times,[]);
});

test("cap carried history, leaving every sample of the resident page intact", () => {
  const times = Array.from({length:33000},(_,i)=>i);
  const first = new WindowSeries();
  assert.equal(first.read(0,"x","",()=>({times,values:times})).count,33000);
  const next = new WindowSeries(first);
  const data = next.read(0,"x","",()=>({times:[33000],values:[33000]}));
  assert.equal(data.count,32768);
  assert.equal(data.times[0],233);
  assert.equal(data.values.at(-1),33000);
});

const times = Array.from({ length: 50 }, (_, i) => i);
const values = times.map((i) => (i % 7 === 3 ? null : (i * 13) % 17));

test("宽度是 0、负数、-0、NaN、无穷：原样返回，不会卡住", () => {
  for (const width of [0, -0, -6, -0.4, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const out = downsample(times, values, width);
    assert.equal(out.t, times);
    assert.equal(out.v, values);
  }
});

test("点数不超过两倍宽度：不抽", () => {
  const out = downsample(times, values, 40);
  assert.equal(out.t.length, 50);
  assert.deepEqual(out.v, values);
});

test("点数多：每桶留最低与最高两点，按时间顺序", () => {
  const out = downsample(times, values, 10); // bucket = 5
  assert.ok(out.t.length <= 20 && out.t.length > 0);
  for (let i = 1; i < out.t.length; i++) assert.ok(out.t[i] > out.t[i - 1], "抽完仍按时间升序");
  // 第一桶 [0..4]：值 0、13、9、null、3 → 最低是 0（下标 0），最高是 13（下标 1）
  assert.deepEqual(out.t.slice(0, 2), [0, 1]);
  // 留下的都与原表一致
  for (let i = 0; i < out.t.length; i++) assert.equal(out.v[i], values[out.t[i]]);
});

test("整桶都没有有限值：什么都不留", () => {
  const t = [0, 1, 2, 3, 4, 5, 6, 7];
  const v = [1, null, null, null, null, null, 2, 3];
  const out = downsample(t, v, 2); // bucket = 4：第一桶只有下标 0 有值，第二桶 6、7
  assert.deepEqual(out.t, [0, 6, 7]);
  assert.equal(isPointValue(null), false);
});

import { alignedDifferences } from "./seriesValues.ts";
test("aligned differences skip gaps and respect threshold", () => {
  const a = {times:[0,1,2,3,4], values:[4,5,null,8,9]};
  const b = {times:[0,2,3,4], values:[3,6,6,5]};
  assert.deepEqual(alignedDifferences(a,b,1), {count:3,first:3,peak:{time:4,delta:4}});
  assert.equal(alignedDifferences(a,a,0).first, undefined);
});

test("envelope preserves exact spikes, gaps and timestamp duplicates at a large epoch", () => {
  const epoch = 1_700_000_000_000_000_000;
  const times = Array.from({length: 8000}, (_, i) => epoch + 1024 * Math.floor(i / 2));
  const values = times.map((_, i): number | null => i % 37);
  values[3910] = -200;
  values[3911] = null;
  values[3912] = 700;
  values[4002] = 800; // outside the viewport
  const samples = { times, values };
  const out = plotEnvelope(samples, times[3000], times[4000], 1);
  assert.deepEqual(out.v, [values[3000], -200, null, 700, values[4001]]);
  assert.equal(out.t[1], out.t[2]);
  assert.equal(plotEnvelope(samples, times[3000], times[4000], 1), out);
  assert.deepEqual(plotEnvelope(samples, times[3910], times[3910], 1).v, [-200, null]);
  assert.deepEqual(plotEnvelope(samples, times[3912], times[3912], 1).v, [700, values[3913]]);
});

test("envelope extrema match every occupied time column for irregularly spaced samples", () => {
  const times = Array.from({length: 49000}, (_, i) => i*i);
  const values = times.map((_, i) => Math.sin(i * 0.27) + Math.cos(i));
  const index = new SeriesEnvelope({ times, values });
  assert.ok(index.byteLength < times.length);
  for (const width of [1, 17, 701]) {
    const start = 93, end = 2200000000;
    const out = index.read(start, end, width);
    assert.ok(out.t.length <= 4 * width);
    let i = 10, j = 0;
    for (let col = 0; col < width; col++) {
      const bound = start + (col + 1) * (end-start) / width;
      const want: number[] = [], got: number[] = [];
      while (times[i] < bound) want.push(values[i++]);
      while (out.t[j] < bound) got.push(out.v[j++]!);
      assert.equal(Math.max(...got), Math.max(...want));
      assert.equal(Math.min(...got), Math.min(...want));
    }
  }
});

test("envelope skips invalid windows, empty data and never bridges missing runs", () => {
  assert.throws(() => new SeriesEnvelope({ times: [1], values: [] }), RangeError);
  assert.deepEqual(plotEnvelope({ times: [], values: [] }, 0, 1, 3), { t: [], v: [] });
  const data = { times: Array.from({length: 1000}, (_, i) => i), values: Array.from({length: 1000}, (_, i) => i % 2 ? null : i) };
  for (const width of [0, -1, NaN, Infinity]) assert.deepEqual(plotEnvelope(data, 0, 800, width).v, []);
  assert.deepEqual(plotEnvelope(data, 5, 2, 20).v, []);
  assert.deepEqual(plotEnvelope(data, 1200, 1500, 20).v, []);
  const { v } = plotEnvelope(data, 3, 838, 9);
  assert.ok(v.length <= 7 * 9);
  assert.ok(v.every((x,i) => !i || x == null || v[i-1] == null));
});
