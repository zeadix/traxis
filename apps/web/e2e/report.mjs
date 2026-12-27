/** 审查报告导出 e2e：标注 + 布局 → 单文件 HTML（内容断言）。 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
await page.goto((process.env.XV_BASE??"http://localhost:5183")+"/?pkg=/samples/drive&theme=dark&lang=zh", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1500);

const r = await page.evaluate(async () => {
  const { buildReportHtml } = await import("/src/report.ts");
  const layout = {
    version: 2,
    outerWindows: { workspace: { id: "workspace", title: "工作区" } },
    outerTree: "workspace",
    inner: { version: 1, windows: { "plot-1": { id: "plot-1", type: "plot", bindId: null, title: "Plot" } }, tree: "plot-1" },
  };
  const html = buildReportHtml({
    pkgUrl: "/samples/drive",
    // 公开样例的真实时间与规模：29.98s、39 通道、11,283 条消息、6 条轨
    startNs: 1700000000000000000,
    endNs: 1700000029980000000,
    channelCount: 39,
    messageCount: 11283,
    trackCount: 6,
    annotations: [
      { id: "a1", timeNs: 1700000000000000000 + 2_500_000_000, note: "泊车完成 <script>", position: [1.5, -2.25, 0], createdAt: Date.UTC(2026, 10, 9) },
      { id: "a2", timeNs: 1700000000000000000 + 5_000_000_000, note: "轨迹偏离", createdAt: Date.UTC(2026, 10, 9) },
    ],
    layout,
    generatedAt: "2026-11-09 12:00:00",
  });
  const redacted = buildReportHtml({
    pkgUrl: "/samples/private-recording", layout, startNs: 1000, endNs: 1000001000,
    channelCount: 1, messageCount: 4, trackCount: 1,
    annotations:[{id:"a",timeNs:1000,note:"private annotation",createdAt:123}],
    includeAnnotations:false,includeLayout:false,includeSource:false,
    conclusion: "sample <script>alert(1)</script>",
    scan:{total:2,inspected:4,partial:true},
    images:["data:image/svg+xml,<svg onload=alert(1)>","https://example.invalid/leak"],
    events:[{kind:"health",from:1000,at:1000,label:"first <img src=x>",clock:"log",original:1000}],
  });
  window.__TAURI_INTERNALS__={};
  const local=buildReportHtml({
    pkgUrl:"/home/example-private/run.xvp",layout:null,startNs:1,endNs:2,
    channelCount:1,messageCount:1,trackCount:1,annotations:[]
  });
  delete window.__TAURI_INTERNALS__;
  const doc=new DOMParser().parseFromString(redacted,"text/html");
  return {
    private: !local.includes("example-private") && !/private-recording|private annotation|plot-1/.test(redacted) && !doc.querySelector("a[href]"),
    safe: !doc.querySelector("img,script") && !redacted.includes("example.invalid") &&
      doc.body.textContent.includes("sample <script>alert(1)</script>"),
    events: doc.body.textContent.includes("first <img src=x>") && doc.body.textContent.includes("1/2") &&
      doc.body.textContent.includes("扫描未覆盖全部数据") && doc.querySelectorAll("svg rect").length===64,
    length: html.length,
    hasTitle: html.includes("审查报告"),
    hasDuration: html.includes("29.98s"),
    hasMessageCount: html.includes("11,283"),
    hasAnnotation1: html.includes("泊车完成"),
    hasAnnotation2: html.includes("轨迹偏离"),
    hasPosition: html.includes("1.50, -2.25, 0.00"),
    // J3 链接修复：复现链接从 `${pkgUrl}?layout=…`（指向数据文件本身）改为应用深链 origin/?pkg=…&layout=…
    hasBrand: html.includes("traxis"),
    hasShareLink: html.includes("pkg=%2Fsamples%2Fdrive") && html.includes("layout="),
    // XSS 转义
    escaped: !html.includes("<script>泊车") && html.includes("&lt;script&gt;"),
    // 布局 JSON 在 <pre> 中经过 HTML 转义
    hasLayoutJson: html.includes("&quot;version&quot;: 2") && html.includes("plot-1"),
    timeLabels: html.includes("2.50s") && html.includes("5.00s"),
  };
});
console.log("报告:", JSON.stringify(r, null, 1));
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok =
  r.private && r.safe && r.events && r.hasTitle && r.hasDuration && r.hasMessageCount && r.hasAnnotation1 && r.hasAnnotation2 &&
  r.hasPosition && r.hasBrand && r.hasShareLink && r.escaped && r.hasLayoutJson && r.timeLabels && errors.length === 0;
console.log(ok ? "OK 审查报告导出（内容+转义+分享链接）通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
