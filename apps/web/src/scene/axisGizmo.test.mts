import assert from "node:assert/strict";
import { test } from "node:test";
import { axisRedraw } from "./axisGizmo.ts";

test("compass tracks camera changes, coalesces bursts and leaves no idle animation loop", () => {
  let camera = {yaw:.8,pitch:.6,dist:10};
  const draws: number[][] = [], requests = new Map<number,FrameRequestCallback>();
  let id = 0;
  const axis = axisRedraw(
    () => camera, c => draws.push([c.yaw,c.pitch]),
    fn => { requests.set(id,fn); return id++; },
    key => { requests.delete(key); },
  );
  const step = () => {
    const callbacks = [...requests.values()];
    requests.clear();
    callbacks.forEach(fn => fn(0));
  };
  axis.invalidate();
  axis.invalidate();
  assert.equal(requests.size,1);
  step();
  assert.deepEqual(draws,[[.8,.6]]);
  for (let i=0;i<3600;i++) {
    camera.dist += 1;
    axis.changed();
    step();
  }
  assert.equal(id,1);
  camera.yaw = .25;
  axis.changed();
  camera = {...camera,pitch:.3};
  axis.changed();
  step();
  assert.deepEqual(draws.at(-1),[.25,.3]);
  assert.equal(draws.length,2);
  axis.invalidate();
  step();
  assert.equal(draws.length,3);
  camera.yaw += .1;
  axis.changed();
  const late = [...requests.values()][0];
  axis.dispose();
  assert.equal(requests.size,0);
  late(0);
  axis.invalidate();
  assert.equal(requests.size,0);
  assert.equal(draws.length,3);
});
