/**
 * 步进对齐的单元测试：node --experimental-strip-types --test src/timeline/step.test.mts
 * 守住：每次 ← / → 落在帧表的下一个 / 上一个时间戳上；抖动大的帧间隔里不会在同一帧上停两次。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { stepFrames } from "./step.ts";

// 样例录制里量到的间隔：86ms 与 252ms 交替（帧间隔抖动大）
const JITTER = [0, 86, 338, 424, 676, 762, 1014, 1100, 1352].map((ms) => ms * 1e6);
const S = 0;
const E = 1.5e9;

test("正好落在帧上：前进 / 后退到相邻那一帧", () => {
  assert.equal(stepFrames(JITTER, JITTER[2], 1, 1, S, E), JITTER[3]);
  assert.equal(stepFrames(JITTER, JITTER[2], -1, 1, S, E), JITTER[1]);
  assert.equal(stepFrames(JITTER, JITTER[2], 1, 10, S, E), JITTER[8], "一次十帧越不过最后一帧");
});

test("落在两帧之间：先到该方向上的下一帧", () => {
  const between = JITTER[2] + 50e6; // 在 338 与 424 之间
  assert.equal(stepFrames(JITTER, between, 1, 1, S, E), JITTER[3]);
  assert.equal(stepFrames(JITTER, between, -1, 1, S, E), JITTER[2]);
});

test("连按几次每次落在不同的帧上；等步长会跨帧、在同一帧上停两次", () => {
  const frames = [0, 400, 500, 900, 1000].map((ms) => ms * 1e6); // 间隔 400 / 100 / 400 / 100，中位数 250
  let t = frames[0];
  const seen: number[] = [];
  for (let i = 0; i < 4; i++) {
    t = stepFrames(frames, t, 1, 1, S, 2e9)!;
    seen.push(t);
  }
  assert.deepEqual(seen, frames.slice(1));
  // 对照：每步 250ms 等步长走到的时间点，与它们各自显示的那一帧
  const fixed = [250, 500, 750, 1000].map((ms) => ms * 1e6);
  const shown = fixed.map((x) => frames.findLast((f) => f <= x));
  assert.deepEqual(shown.slice(0, 3), [frames[0], frames[2], frames[2]], "400 那一帧没停过，500 那一帧停了两次");
});

test("Shift ×10：数十帧；末尾夹在 endNs，开头夹在 startNs", () => {
  assert.equal(stepFrames(JITTER, JITTER[1], 1, 10, S, E), JITTER[8]);
  assert.equal(stepFrames(JITTER, JITTER[7], 1, 10, S, E), JITTER[8], "数十帧越不过最后一帧");
  assert.equal(stepFrames(JITTER, JITTER[1], -1, 10, S, E), S);
  assert.equal(stepFrames(JITTER, S, -1, 1, S, E), S);
  assert.equal(stepFrames(JITTER, E, 1, 1, S, E), E);
});

test("重复的时间戳当作同一帧；空表返回 null；带浮点尾数的播放头也对得上", () => {
  const dup = [10, 10, 20, 30].map((ms) => ms * 1e6);
  assert.equal(stepFrames(dup, 10e6, 1, 1, S, E), 20e6);
  assert.equal(stepFrames(dup, 20e6, -1, 1, S, E), 10e6);
  assert.equal(stepFrames([], 5e6, 1, 1, S, E), null);
  assert.equal(stepFrames(null, 5e6, 1, 1, S, E), null);
  assert.equal(stepFrames(JITTER, JITTER[3] + 0.4, 1, 1, S, E), JITTER[4]);
});

test("纪元纳秒量级（超过 2^53，JS 数字只能分辨 256 纳秒）：从某一帧往后退仍然退一帧", () => {
  const base = 1_785_598_913_166_000_000; // 真实录制的起点量级
  const epoch = JITTER.map((t) => base + t);
  // 这个量级上 base + 86ms 并不精确等于写下去的整数：减 1 纳秒没有效果
  assert.equal(epoch[1] - 1, epoch[1]);
  assert.equal(stepFrames(epoch, epoch[3], -1, 1, epoch[0], epoch[8] + 1e9), epoch[2]);
  assert.equal(stepFrames(epoch, epoch[3], 1, 1, epoch[0], epoch[8] + 1e9), epoch[4]);
  // 落在两帧之间（离前一帧 10 微秒以上）：先到该方向上的下一帧
  assert.equal(stepFrames(epoch, epoch[3] + 1e5, -1, 1, epoch[0], epoch[8] + 1e9), epoch[3]);
});
