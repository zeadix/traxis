import assert from "node:assert/strict";
import {test} from "node:test";
import {linkScenePrograms} from "./glPrograms.ts";

const pairs: [string, string][] = Array.from({length:5}, () => ["vertex","fragment"]);
function driver(error?: "link" | "allocate") {
  const order: string[] = [];
  const deleted = new Set<unknown>();
  const detached = new Set<unknown>();
  const gl = {
    createProgram: () => ({}),
    createShader: () => error === "allocate" && deleted.size === 3 ? null : {},
    shaderSource() {}, compileShader() {}, attachShader() {},
    linkProgram() { order.push("link"); },
    getProgramParameter() { order.push("status"); return error !== "link"; },
    getProgramInfoLog: () => "failed program",
    getShaderInfoLog: () => "bad vertex",
    deleteShader(s: unknown) { assert(!deleted.has(s)); deleted.add(s); },
    detachShader(_: unknown, s: unknown) { assert(!detached.has(s)); detached.add(s); },
    deleteProgram(p: unknown) { assert(!deleted.has(p)); deleted.add(p); },
  } as unknown as WebGL2RenderingContext;
  return {gl,order,deleted,detached};
}

test("all scene links precede status reads, and only linked programs stay live", () => {
  const {gl,order,deleted,detached} = driver();
  assert.deepEqual(linkScenePrograms(gl,[]),[]);
  const result = linkScenePrograms(gl,pairs);
  assert.equal(result.length,5);
  assert.deepEqual(order,[...Array(5).fill("link"),...Array(5).fill("status")]);
  assert.equal(deleted.size,10);
  assert.deepEqual(deleted,detached);
});

test("a failed batch releases all programs and shaders including partially attached pairs", () => {
  const bad = driver("link");
  assert.throws(() => linkScenePrograms(bad.gl,pairs), /bad vertex/);
  assert.equal(bad.deleted.size,15);
  assert.equal(bad.detached.size,10);
  const partial = driver("allocate");
  assert.throws(() => linkScenePrograms(partial.gl,pairs), /allocation/);
  assert.equal(partial.deleted.size,5);
  assert.equal(partial.detached.size,3);
});
