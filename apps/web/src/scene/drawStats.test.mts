import test from "node:test";
import assert from "node:assert/strict";
import {sceneDrawStats} from "./drawStats.ts";
import {contentCounter} from "../gpu/contentFrames.ts";

test("surface redraws do not count as new input or reset content gaps", () => {
  const data: DOMStringMap = {};
  const update = contentCounter(data);
  update(undefined,0);
  assert.equal(data.mediaContentFrames,"0");
  update("a",10); update("a",100); update("b",135);
  assert.equal(data.mediaContentFrames,"2");
  assert.equal(data.mediaMaxGapMs,"125.00");
  update("a",150);
  assert.equal(data.mediaGapMs,"15.00");
  assert.equal(data.mediaMaxGapMs,"125.00");
});

test("WebGPU queue completion, repeat and renderer disposal", async () => {
  const dataset: DOMStringMap = {};
  const canvas = {isConnected:true,hasAttribute:()=>false,closest:()=>({dataset})} as unknown as HTMLCanvasElement;
  const stats = sceneDrawStats(canvas);
  const finish: (()=>void)[] = [];
  const queue = {onSubmittedWorkDone:()=>new Promise<void>(resolve=>finish.push(resolve))};
  for(const key of ["stamp1","stamp1","stamp2"]) stats.submitted(performance.now(),key,queue);
  assert.equal(dataset.mediaSubmissions,"3");
  assert.equal(dataset.mediaFrames,"0");
  finish[0](); finish[1](); await Promise.resolve();
  assert.equal(dataset.mediaFrames,"2");
  assert.equal(dataset.mediaContentFrames,"1");
  stats.dispose();
  finish[2](); await Promise.resolve();
  assert.equal(dataset.mediaFrames,"2");
});
