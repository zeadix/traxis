import assert from "node:assert/strict";
import { test } from "node:test";
import { detectionLimit, pairDetections, readDetections } from "./detectionPairs.ts";

test("matches explicit nested IDs and keeps per-source rendering identities", () => {
  const a = readDetections({ objects: [{ tracked: { id: 21 }, id: "box-1" }, {tracked:{ id:"a" }}] },
    { list: "objects", key: "tracked.id", renderId: "id" });
  const b = readDetections([{ track: "21", name: "cube" }, { track: "b" }, {}],
    { list: "", key: "track", renderId: "name" });
  const rows = pairDetections(a.detections, b.detections);
  assert.deepEqual(rows.map(row => row.status), ["paired", "a-only", "b-only"]);
  assert.deepEqual(rows[0].a[0], { key:"21", renderId:"box-1" });
  assert.deepEqual(rows[0].b[0], { key:"21", renderId:"cube" });
  assert.equal(b.unidentified, 1);
});

test("refuses incomplete arrays and treats duplicate or distinct IDs explicitly", () => {
  const binding = { list: "", key: "id", renderId: "" };
  const data = readDetections([{ id: "x" }, { id: "x" }, { id: "X" }, { id: 2 ** 53 }], binding);
  assert.equal(data.unidentified, 1);
  assert.equal(pairDetections(data.detections, [{key:"x"}]).find(row => row.key === "x")?.status, "ambiguous");
  assert.equal(pairDetections(data.detections, []).find(row => row.key === "X")?.status, "a-only");
  assert.throws(() => readDetections({}, binding), /array/);
  assert.throws(() => readDetections(Array(detectionLimit + 1), binding), /limit/);
  assert.equal(readDetections([Object.create({id:"inherited"})], binding).unidentified, 1);
});

test("scores only unique identified rows and leaves undefined rates blank", async () => {
  const { scoreDetections } = await import("./detectionPairs.ts");
  const counts = {paired:4, "a-only":1, "b-only":2, ambiguous:0};
  assert.deepEqual(scoreDetections(counts, 0), {missed:1, falsePositive:2, precision:4 / 6, recall:4 / 5});
  assert.equal(scoreDetections(counts, 1), undefined);
  assert.equal(scoreDetections({...counts, ambiguous:1}, 0), undefined);
  assert.equal(scoreDetections({paired:0,"a-only":0,"b-only":0,ambiguous:0}, 0)?.precision, null);
});
