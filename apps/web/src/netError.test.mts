/**
 * 取数失败的分类单元测试：node --experimental-strip-types --test src/netError.test.mts
 * 守住两件事：取数层的统一写法能被认回来（哪怕只剩 message——穿过 worker 边界）；
 * 取消不算失败、认不出的错误不乱归类。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { classifyNetError, errorText, httpError, httpStatusOf, isCancelledError, isNetError } from "./netError.ts";

test("HTTP 状态码各归各类，地址从文字里抠出来", () => {
  assert.deepEqual(classifyNetError(httpError(404, "http://h/pkg/index.bin")), { kind: "not-found", status: 404, url: "http://h/pkg/index.bin" });
  assert.deepEqual(classifyNetError(httpError(410, "http://h/a.xvp")), { kind: "not-found", status: 410, url: "http://h/a.xvp" });
  assert.deepEqual(classifyNetError(httpError(403, "http://h/p")), { kind: "forbidden", status: 403, url: "http://h/p" });
  assert.deepEqual(classifyNetError(httpError(401, "http://h/p")), { kind: "forbidden", status: 401, url: "http://h/p" });
  assert.deepEqual(classifyNetError(httpError(416, "http://h/p")), { kind: "range", status: 416, url: "http://h/p" });
  assert.deepEqual(classifyNetError(httpError(500, "http://h/p")), { kind: "server", status: 500, url: "http://h/p" });
  assert.deepEqual(classifyNetError(httpError(503, "http://h/p")), { kind: "server", status: 503, url: "http://h/p" });
});

test("穿过 worker 边界（错误被 String() 过、只剩 message）也认得", () => {
  const throughWorker = String(httpError(500, "http://h/p/tracks/a.bin"));
  assert.deepEqual(classifyNetError(throughWorker), { kind: "server", status: 500, url: "http://h/p/tracks/a.bin" });
  assert.deepEqual(classifyNetError(`Error: ${throughWorker}`), { kind: "server", status: 500, url: "http://h/p/tracks/a.bin" });
  // 不带地址的旧写法（曾经 rangeLoader 只抛 `HTTP 404`）也认
  assert.deepEqual(classifyNetError(new Error("HTTP 404")), { kind: "not-found", status: 404, url: undefined });
});

test("状态码不会被别的数字冒充", () => {
  assert.equal(httpStatusOf("pack 000404 里缺 3 页"), null);
  assert.equal(httpStatusOf("HTTPX 500"), null);
});

test("浏览器网络错误、离线", () => {
  assert.equal(classifyNetError(new TypeError("Failed to fetch")).kind, "unreachable");
  assert.equal(classifyNetError(new TypeError("NetworkError when attempting to fetch resource.")).kind, "unreachable");
  assert.equal(classifyNetError("Load failed").kind, "unreachable");
  assert.equal(classifyNetError("net::ERR_CONNECTION_REFUSED").kind, "unreachable");
});

test("包不对：index.bin 的魔数、pack 读取失败", () => {
  assert.equal(classifyNetError("index 解码失败：invalid magic bytes").kind, "not-package");
  assert.equal(classifyNetError("pack 读取失败：tracks/track-003-pack-00000.bin").kind, "pack");
});

test("取消不是失败；解码 / 界面错误不乱归类", () => {
  const abort = new Error("The user aborted a request.");
  abort.name = "AbortError";
  assert.equal(isCancelledError(abort), true);
  assert.equal(isCancelledError("signal is aborted without reason"), true);
  assert.equal(isNetError(abort), false, "取消不是取数失败，不该进引导");
  for (const msg of ["此浏览器不支持 WebCodecs", "帧不属于任何 GOP", "frame worker 初始化超时", "视频解码失败", ""]) {
    assert.equal(isNetError(msg), false, msg);
    assert.equal(classifyNetError(msg).kind, "unknown", msg);
  }
});

test("errorText 去掉 Error: 前缀，字符串原样", () => {
  assert.equal(errorText(new Error("x")), "x");
  assert.equal(errorText("Error: y"), "y");
  assert.equal(errorText("raw"), "raw");
});
