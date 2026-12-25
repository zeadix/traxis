/**
 * 整形代理（弱网链路模拟）：一条共享管道。响应头先回（客户端断开时服务端能立刻看到），响应体按管道的节奏分片发送。
 * hold(fn) 压住之后第一个满足 fn 的请求，直到 release() 或客户端断开——用来做「预取在途」的确定性场景。
 *
 * 弱网回放（net-playback.mjs）与公开性能基准（scripts/bench.mjs）共用：带宽是整条管道共享的上限（Mbps），时延是每个响应的第一字节之前加的毫秒数。
 */
import http from "node:http";

export async function startShaper({ upstream, latencyMs, mbps }) {
  const bytesPerMs = (mbps * 1e6) / 8 / 1000;
  const now = () => performance.timeOrigin + performance.now();
  const HOP = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"];
  const log = [];
  let queue = [];
  let active = null;
  let nextFree = 0;
  let hold = null;
  const held = [];
  const leavePipe = (rec) => {
    clearTimeout(rec.timer);
    rec.done = true;
    rec.tEnd = now();
    if (active === rec) {
      active = null;
      nextFree = rec.tEnd;
    }
    pump();
  };
  const finish = (rec) => {
    if (!rec.res.writableEnded) rec.res.end();
    leavePipe(rec);
  };
  const pump = () => {
    while (!active && queue.length > 0) {
      const rec = queue.shift();
      if (rec.done) continue;
      active = rec;
      const dur = rec.bytes / bytesPerMs;
      const t0 = Math.max(now() + latencyMs, nextFree);
      rec.tFirst = t0;
      let pos = 0;
      const step = () => {
        if (rec.done) return;
        const target = dur > 0 ? Math.min(rec.bytes, Math.floor(((now() - t0) / dur) * rec.bytes)) : rec.bytes;
        if (target > pos) {
          rec.res.write(rec.body.subarray(pos, target));
          rec.sent = pos = target;
        }
        if (pos >= rec.bytes) return finish(rec);
        rec.timer = setTimeout(step, 4);
      };
      rec.timer = setTimeout(step, Math.max(0, t0 - now()));
      return;
    }
  };
  const server = http.createServer(async (req, res) => {
    const rec = { id: log.length + 1, tReq: now(), method: req.method, path: req.url, range: req.headers.range ?? "", status: 0, bytes: 0, sent: 0, tFirst: 0, tEnd: 0, aborted: false, held: false, done: false, res };
    log.push(rec);
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-expose-headers", HOP.join(", "));
    if (req.method === "OPTIONS") {
      res.setHeader("access-control-allow-methods", "GET, HEAD, OPTIONS");
      res.setHeader("access-control-allow-headers", req.headers["access-control-request-headers"] ?? "range");
      res.writeHead(204);
      res.end();
      rec.done = true;
      return;
    }
    res.on("close", () => {
      if (!rec.done) {
        rec.aborted = true; // 客户端断开：停发、让出管道
        leavePipe(rec);
      }
    });
    try {
      const headers = {};
      for (const k of ["range", "if-none-match", "if-modified-since"]) if (req.headers[k]) headers[k] = req.headers[k];
      const src = await fetch(upstream + req.url, { method: req.method, headers });
      if (rec.done) return; // 取上游期间客户端已经断开
      rec.status = src.status;
      for (const k of HOP) {
        const v = src.headers.get(k);
        if (v !== null) res.setHeader(k, v);
      }
      rec.body = Buffer.from(await src.arrayBuffer());
      if (rec.done) return;
      rec.bytes = rec.body.length;
      res.writeHead(rec.status);
      if (rec.bytes === 0) return finish(rec);
      if (hold && hold(rec)) {
        hold = null;
        rec.held = true;
        held.push(rec);
        return;
      }
      queue.push(rec);
      pump();
    } catch {
      if (rec.done) return;
      rec.status = 502;
      res.writeHead(502);
      res.end();
      rec.done = true;
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    log,
    isVideo: (rec) => /\/tracks\/.*\.bin$/.test(rec.path),
    busy: () => active !== null || queue.length > 0 || held.some((r) => !r.done),
    bytesSince: (n) => log.slice(n).reduce((a, r) => a + r.sent, 0),
    hold: (fn) => {
      hold = fn;
    },
    release: () => {
      hold = null;
      for (const r of held.splice(0)) if (!r.done) queue.push(r);
      pump();
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

