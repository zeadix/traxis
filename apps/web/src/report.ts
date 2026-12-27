/**
 * 将标注、诊断事件、截图、结论和可选布局导出为离线 HTML。
 * 报告可在离线环境打开，含可点击的时间轴标注、布局分享链接（?layout=）。
 */
import { isDesktop } from "./tauri-bridge";
import {shareable} from "./catalog";
import { getLang, getLocale, localWords, t } from "./i18n";
import { layoutToShareParam, shareLayoutJson, type WorkspaceLayoutV2 } from "./panels/registry";
import type { Annotation } from "./annotations";
import type { ReviewEvent } from "./EventTrack";
import words from "./timeline/reportWords.json";
import eventWords from "./timeline/eventWords.json";

export interface ReportOptions {
  events?: ReviewEvent[];
  scan?: {total:number; inspected:number; partial:boolean};
  includeSource?: boolean;
  includeLayout?: boolean;
  includeAnnotations?: boolean;
  conclusion?: string;
  images?: string[];
}

export interface ReportInput extends ReportOptions {
  pkgUrl: string;
  startNs: number;
  endNs: number;
  channelCount: number;
  messageCount: number;
  trackCount: number;
  annotations: Annotation[];
  layout: WorkspaceLayoutV2 | null;
  /** 生成时间（ISO） */
  generatedAt?: string;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
}

// Desktop's POSIX paths resemble root-relative Web URLs. Never put a
// native path in either a link, the document title or the download filename.
function reportSource(input: ReportInput) {
  if (input.includeSource===false || !shareable(input.pkgUrl)) return "";
  if (isDesktop() && !/^https?:\/\//.test(input.pkgUrl)) return "";
  return input.pkgUrl;
}

export function buildReportHtml(input: ReportInput): string {
  const w = localWords(words[getLang()]);
  const source = reportSource(input);
  const layout = input.includeLayout===false ? null : input.layout;
  const annotations = input.includeAnnotations===false ? [] : input.annotations;
  const dur = ((input.endNs - input.startNs) / 1e9).toFixed(2);
  const rel = (t: number) => ((t - input.startNs) / 1e9).toFixed(2);
  const layoutParam = layout ? layoutToShareParam(layout) : "";
  // Preserve subpath deployments such as /app/ in deep links.
  const origin = typeof location !== "undefined" && /^https?:$/.test(location.protocol)
    ? location.origin + location.pathname : "https://traxis.zeadix.com/app/";
  const appLink = (tSec?: string) => {
    if(!source)return "";
    const enc = encodeURIComponent(source);
    let u = `${origin}?pkg=${enc}`;
    if (layoutParam) u += `&layout=${layoutParam}`;
    if (tSec) u += `&t=${tSec}`;
    return u;
  };
  const shareUrl = appLink();
  const linkFor = (a: Annotation) => appLink(Math.max(0, (a.timeNs - input.startNs) / 1e9).toFixed(3));

  const rows = [...annotations]
    .sort((a, b) => a.timeNs - b.timeNs)
    .map(
      (a, i) => `
      <tr>
        <td class="idx">${i + 1}</td>
        <td class="t"><a ${source?'href="'+esc(linkFor(a))+'"':""}>${rel(a.timeNs)}s${a.t1Ns !== undefined ? `~${rel(a.t1Ns)}s` : ""}</a></td>
        <td class="note">${esc(a.note || t("report.noNote"))}${a.t1Ns !== undefined ? ` <span style="color:#4f9cf9">${esc(t("report.rangeTag"))}</span>` : ""}</td>
        <td class="pos">${a.position ? a.position.map((v) => v.toFixed(2)).join(", ") : "—"}</td>
        <td class="created">${new Date(a.createdAt).toLocaleString()}</td>
      </tr>`,
    )
    .join("");

  const layoutJson = layout ? shareLayoutJson(layout, 2) : "{}";
  const events = [...(input.events??[])].sort((a,b)=>a.at-b.at);
  const audit = localWords(eventWords[getLang()]);
  const bins = Array<number>(64).fill(0);
  const eventRows = events.map(e=>{
    const position = (e.at-input.startNs)/Math.max(1,input.endNs-input.startNs);
    bins[Math.max(0,Math.min(63,Math.floor(position*64)))]++;
    // Keep the layout URL once per report. Duplicating a large encoded layout
    // in thousands of event rows would inflate the offline file considerably.
    const link = source && source.length<=2048 ? origin+"?pkg="+encodeURIComponent(source)+
      "&t="+Math.max(0,(e.at-input.startNs)/1e9).toFixed(6) : "";
    const at = ((e.at-input.startNs)/1e9).toFixed(3);
    const range = e.to!=null && e.to>e.from ? rel(e.from)+"–"+rel(e.to)+"s" : "";
    const kind = t(e.kind==="health"?"panel.health":e.kind==="signals"?"panel.signals":e.kind==="log"?"panel.log":"report.annotations");
    return `<tr><td class="t"><a ${link?'href="'+esc(link)+'"':""}>${at}s</a><br>${range}</td>
      <td>${esc(kind)}</td><td>${esc(e.clock??"—")}<br>${esc(String(e.original??e.at))} ns</td>
      <td class="note">${esc(e.label)}</td></tr>`;
  }).join("");
  const peak = Math.max(1,...bins);
  const bars = bins.map((n,i)=>{
    const height=Math.round(n*50/peak);
    return `<rect x="${i*10}" y="${50-height}" width="8" height="${height}"><title>${n}</title></rect>`;
  }).join("");
  const figures = (input.images??[]).slice(0,6).filter(src=>/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(src))
    .map((src,i)=>`<figure><img src="${src}" alt="${esc(w.images)} ${i+1}"></figure>`).join("");

  return `<!DOCTYPE html>
<html lang="${esc(getLang() === "zh" ? "zh-CN" : getLocale())}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${esc(t("report.title", { name: source.split("/").filter(Boolean).pop() ?? "package" }))}</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; padding: 32px; background: #0d0f12; color: #cdd6e4;
         font-family: system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.6; }
  h1 { font-size: 20px; margin: 0 0 4px; color: #e6e9ef; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .5px; color: #a8b4c8;
       margin: 28px 0 10px; border-bottom: 1px solid #232732; padding-bottom: 6px; }
  .meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
  .card { background: #16181d; border: 1px solid #232732; border-radius: 6px; padding: 10px 14px; }
  .card .k { font-size: 10px; color: #a8b4c8; text-transform: uppercase; }
  .card .v { font-size: 15px; color: #e6e9ef; font-family: ui-monospace, monospace; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th { text-align: left; color: #a8b4c8; font-weight: normal; font-size: 10px;
       text-transform: uppercase; padding: 6px 8px; border-bottom: 1px solid #232732; }
  td { padding: 6px 8px; border-bottom: 1px solid #14171d; vertical-align: top; }
  td.idx { color: #a8b4c8; width: 36px; }
  td.t a, .link a { color: #4f9cf9; text-decoration: none; font-family: ui-monospace, monospace; }
  td.pos, td.created { color: #8b93a1; font-family: ui-monospace, monospace; font-size: 11px; }
  .empty { color: #a8b4c8; font-style: italic; }
  pre { background: #16181d; border: 1px solid #232732; border-radius: 6px; padding: 12px;
        overflow: auto; font-size: 11px; color: #8b93a1; max-height: 320px; }
  .link { word-break: break-all; font-family: ui-monospace, monospace; font-size: 11px;
          background: #16181d; border: 1px solid #232732; border-radius: 6px; padding: 10px; }
  footer { margin-top: 32px; color: #a8b4c8; font-size: 10px; }
  body {max-width:1152px;margin:auto;padding:clamp(12px,3vw,32px)}
  td, .findings {overflow-wrap:anywhere;white-space:pre-wrap}
  figure {margin:16px 0;break-inside:avoid}
  img {width:100%;height:auto}
  svg {width:100%;height:56px;fill:#71b8ff}
  tr {break-inside:avoid}
  @media print {
    * {color:#111!important;background:white!important}
    pre {max-height:none;white-space:pre-wrap;word-break:break-word}
    h2 {break-after:avoid}
  }
</style>
</head>
<body>
  <h1>${esc(t("report.heading"))}</h1>
  <div style="font-size: 12px; color: #8b93a1; margin-bottom: 20px;">${esc(source||(input.includeSource===false?w.omitted:t("ux.shareBlocked")))}</div>

  <h2>${esc(t("report.overview"))}</h2>
  <div class="meta">
    <div class="card"><div class="k">${esc(t("report.duration"))}</div><div class="v">${dur}s</div></div>
    <div class="card"><div class="k">${esc(t("report.tracks"))}</div><div class="v">${input.trackCount}</div></div>
    <div class="card"><div class="k">${esc(t("report.channels"))}</div><div class="v">${input.channelCount}</div></div>
    <div class="card"><div class="k">${esc(t("report.messages"))}</div><div class="v">${input.messageCount.toLocaleString()}</div></div>
    <div class="card"><div class="k">${esc(t("report.annotations"))}</div><div class="v">${annotations.length}</div></div>
  </div>

  ${input.conclusion ? `<h2>${esc(w.conclusion)}</h2><div class="findings">${esc(input.conclusion)}</div>` : ""}
  ${figures}
  ${input.scan || events.length ? `<h2>${esc(audit.title)}</h2>
    ${input.scan ? `<p>${esc(audit.samples)} · ${input.scan.inspected}　${esc(w.scope)} · ${events.length}/${input.scan.total}</p>
    ${input.scan.partial?`<p>${esc(w.partial)}</p>`:""}`:""}
    ${events.length ? `<h3>${esc(w.distribution)}</h3><svg viewBox="0 0 640 50" preserveAspectRatio="none" role="img" aria-label="${esc(w.distribution)}">${bars}</svg>
    <table><thead><tr><th>${esc(t("report.colTime"))}</th><th>${esc(t("ux.events"))}</th><th>${esc(t("lab.clock"))}</th><th>${esc(t("report.colNote"))}</th></tr></thead>
    <tbody>${eventRows}</tbody></table>` : `<p>${esc(t("lab.empty"))}</p>`}` : ""}
  ${input.includeAnnotations===false ? "" : `<h2>${esc(t("report.annotationsCount", { count: annotations.length }))}</h2>
  ${
    annotations.length === 0
      ? `<div class="empty">${esc(t("report.empty"))}</div>`
      : `<table>
    <thead><tr><th>#</th><th>${esc(t("report.colTime"))}</th><th>${esc(t("report.colNote"))}</th><th>${esc(t("report.colPos"))}</th><th>${esc(t("report.colCreated"))}</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`
  }`}

  ${source ? `<h2>${esc(t("report.reproLayout"))}</h2>
  <div class="link"><a href="${esc(shareUrl)}">${esc(shareUrl)}</a></div>
  <div style="font-size: 11px; color: #a8b4c8; margin-top: 6px;">
    ${layout?esc(t("report.reproHint")):""}
  </div>` : ""}

  ${layout ? `<h2>${esc(t("report.layoutData"))}</h2>
  <pre>${esc(layoutJson)}</pre>` : ""}

  <footer>${esc(t("report.generatedBy"))}${input.generatedAt ? ` · ${esc(input.generatedAt)}` : ""}</footer>
</body>
</html>`;
}

/** 触发下载（离线单文件）。 */
export function downloadReport(input: ReportInput) {
  const html = buildReportHtml(input);
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  const name = (reportSource(input).split("/").filter(Boolean).pop() ?? "package").replace(/\.xvp$/, "");
  a.download = `${name}-review-report.html`;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),15000);
}
