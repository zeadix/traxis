import { test } from "node:test";
import assert from "node:assert/strict";
import { partitionCloud, intersects, STRIDE } from "../../scripts/cloudTiles.mjs";

test("spatial tiles preserve complete point records, ordering and half-open bounds", () => {
  const bytes = new Uint8Array(STRIDE * 6);
  const view = new DataView(bytes.buffer);
  [-16, 0, 16, -2, 0.5, -17].forEach((x, i) => {
    view.setFloat32(i * STRIDE, x, true);
    view.setUint32(i * STRIDE + 16, i, true);
  });
  const tiles = partitionCloud(bytes, 16);
  assert.equal(tiles.length, 4);
  const visible = tiles.filter(t => intersects(t, { x0: -16, y0: 0, x1: 0, y1: 16 }));
  assert.equal(visible.length, 1);
  assert.deepEqual(visible[0].raw, new Uint8Array([...bytes.slice(0, STRIDE), ...bytes.slice(STRIDE*3, STRIDE*4)]));
  assert.equal(tiles.reduce((n,t) => n+t.raw.length, 0), bytes.length);
});

test("empty or malformed clouds produce no fabricated tile", () => {
  assert.deepEqual(partitionCloud(new Uint8Array(), 16), []);
  assert.throws(() => partitionCloud(new Uint8Array(1), 16), RangeError);
  assert.throws(() => partitionCloud(new Uint8Array(STRIDE), 0), RangeError);
  const bytes = new Uint8Array(STRIDE);
  new DataView(bytes.buffer).setFloat32(0, NaN, true);
  assert.throws(() => partitionCloud(bytes, 16), RangeError);
});
