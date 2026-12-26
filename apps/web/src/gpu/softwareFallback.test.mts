import assert from "node:assert/strict";
import {test} from "node:test";
import {softwareFallback} from "./media.ts";

test("an automatic standalone video avoids software GPU uploads, without overriding a chosen backend", () => {
  assert.equal(softwareFallback("video", "auto", true), "software");
  for (const backend of ["webgpu", "webgl2", "2d"] as const) {
    assert.equal(softwareFallback("video", backend, true), undefined);
    assert.equal(softwareFallback("image", backend, true), undefined);
  }
  for (const hardware of [false, undefined]) {
    assert.equal(softwareFallback("video", "auto", hardware), undefined);
    assert.equal(softwareFallback("image", "auto", hardware), undefined);
  }
});
test("the wall keeps its grouped video path and decoded images retain their existing fallback", () => {
  const wall = {};
  assert.equal(softwareFallback("video", "auto", true, wall), undefined);
  assert.equal(softwareFallback("image", "auto", true, wall), "softwareImage");
  assert.equal(softwareFallback("image", "auto", true), "softwareImage");
});
