#!/usr/bin/env node
/**
 * oEmbed 端点（X5.4，可选）：GET /oembed?url=<分享链接> → JSON 卡片（title/html）。
 * 聊天工具（Slack / Discord 等）贴链接时按 oEmbed 规范拉这个端点出预览卡。
 *
 *   node deploy/oembed.mjs [--port 9150] [--base https://xvdata.example]
 *
 * 卡片里嵌一个 iframe（同一 base 的查看器，带 ?pkg= 深链）。纯静态：不读任何后端状态。
 */
import http from "node:http";
import { URL } from "node:url";

const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const PORT = Number(arg("--port", "9150"));
const BASE = (arg("--base", "") || process.env.XV_OEMBED_BASE || "").replace(/\/$/, "");

const server = http.createServer((req, res) => {
  const u = new URL(req.url ?? "/", "http://localhost");
  if (u.pathname !== "/oembed") {
    res.writeHead(404).end();
    return;
  }
  res.setHeader("Access-Control-Allow-Origin", "*");
  const target = u.searchParams.get("url");
  if (!target) {
    res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "missing url" }));
    return;
  }
  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "bad url" }));
    return;
  }
  const pkg = parsed.searchParams.get("pkg") ?? "";
  const title = pkg ? `traxis · ${decodeURIComponent(pkg.split("/").filter(Boolean).pop() ?? "recording")}` : "traxis";
  const embedBase = BASE || `${parsed.protocol}//${parsed.host}`;
  const src = `${embedBase}/${parsed.search}`;
  const body = {
    version: "1.0",
    type: "rich",
    title,
    provider_name: "traxis",
    html: `<iframe src="${src}" width="960" height="540" frameborder="0" allowfullscreen></iframe>`,
    width: 960,
    height: 540,
  };
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`oembed: http://127.0.0.1:${PORT}/oembed?url=<查看器分享链接>（base ${BASE || "(同链接)"}）`);
});
