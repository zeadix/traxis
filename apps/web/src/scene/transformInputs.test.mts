import assert from "node:assert/strict";
import { test } from "node:test";
import { reconcileTransforms, TransformInputs } from "./transformInputs.ts";

const frame = (x: number) => ({m: Float32Array.of(1,0,0,0,1,0,0,0,1), t:[x,0,0] as [number,number,number]});

test("stationary layers reuse transformed geometry while sibling joints move", () => {
  const first = new Map([["base", frame(1)], ["elbow", frame(2)]]);
  const inputs = new TransformInputs();
  const resolve = inputs.resolver(first)!;
  assert.equal(resolve("base"), first.get("base"));
  assert.equal(resolve("unknown"), null);
  const next = new Map([["base", frame(1)], ["elbow", frame(3)]]);
  assert.ok(reconcileTransforms(first, next));
  assert.ok(inputs.matches(next));
  assert.ok(!reconcileTransforms(first, new Map([["base", frame(1)], ["elbow", frame(2)]])));
  const turn = frame(1);
  turn.m[0] = -1;
  for (const changed of [frame(1 + Number.EPSILON), turn]) {
    const update = new Map(next).set("base", changed);
    assert.ok(reconcileTransforms(next, update));
    assert.ok(!inputs.matches(update));
  }
  assert.ok(!inputs.matches(new Map([["elbow", frame(3)]])));
  assert.ok(!inputs.matches(new Map(next).set("unknown", frame(4))));
  assert.ok(!inputs.matches(new Map()));
  const missing = new TransformInputs();
  assert.equal(missing.resolver(new Map()), undefined);
  assert.ok(missing.matches(new Map()));
  assert.ok(!missing.matches(next));
});
