// Offline diagnostics for e2e/stability.mjs. Never changes the test's verdict.
import { readFileSync } from "node:fs";
const lines = readFileSync(process.argv[2], "utf8").split(/\r?\n/);
const rows = lines.filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
if (!rows.length) throw Error("No stability samples");
function slope(series) {
  if (series.length < 2) return null;
  const av = series.reduce((a, s) => a + s.t, 0) / series.length;
  const sum = series.reduce((a, s) => a + (s.t - av) ** 2, 0);
  if (!sum) return null;
  return +((series.reduce((a, s) => a + (s.t - av) * s.heap, 0) * 60000) / sum / 1e6).toFixed(4);
}
const mb = (value) => +(value / 1e6).toFixed(3);
const blocks = [];
let block = [];
for (const line of lines) {
  if (line.startsWith("{")) block.push(JSON.parse(line));
  if (/^窗口 \d+\//.test(line) && block.length) {
    const heaps = block.map((s) => s.heap).sort((a, b) => a - b);
    blocks.push({
      n: block.length,
      t: block[0].t,
      heap: heaps[Math.floor(heaps.length * 0.1)],
      medianMB: mb(heaps[Math.floor(heaps.length / 2)]),
      slopeMBPerMinute: slope(block),
      workerMB: mb(block.at(-1).workerResident),
    });
    block = [];
  }
}
const final = lines.find((l) => /^(FAIL|OK) 长稳测试/.test(l));
console.log(
  JSON.stringify(
    {
      verdict: final ?? "incomplete",
      failures: lines.filter((l) => l.startsWith("FAIL ")),
      samples: rows.length,
      elapsedSeconds: (rows.at(-1).t - rows[0].t) / 1000,
      heapSlopeMBPerMinute: slope(rows),
      p10TrendMBPerMinute: slope(blocks),
      maxWorkerMB: mb(Math.max(...rows.map((s) => s.workerResident))),
      gapsAtLastSample: rows.at(-1).gaps,
      windows: blocks.map(({ t, heap, ...rest }) => ({ ...rest, p10MB: mb(heap) })),
    },
    null,
    2,
  ),
);
