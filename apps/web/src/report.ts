/**
 * 审查报告导出（P2）：把标注 + 布局 + 包元数据打包成单文件 HTML。
 * 报告可在离线环境打开，含可点击的时间轴标注、布局分享链接（?layout=）。
 */
import {shareable} from "./catalog";
import { getLang, getLocale, t } from "./i18n";
import { layoutToShareParam, shareLayoutJson, type WorkspaceLayoutV2 } from "./panels/registry";
import type { Annotation } from "./annotations";

export interface ReportInput {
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

export function buildReportHtml(input: ReportInput): string {
  const source=shareable(input.pkgUrl)?input.pkgUrl:"";
  const dur = ((input.endNs - input.startNs) / 1e9).toFixed(2);
  const rel = (t: number) => ((t - input.startNs) / 1e9).toFixed(2);
  const layoutParam = input.layout ? layoutToShareParam(input.layout) : "";
  // J3 链接修复：此前 shareUrl 是 `${pkgUrl}?layout=…`——指向数据文件本身（打开是原始字节）。
  // 正确形态是应用深链：origin + /?pkg=…&layout=…（标注行另带 &t= 打开即定位）。
  const origin = typeof location !== "undefined" ? location.origin : "";
  const appLink = (tSec?: string) => {
    if(!source)return "";
    const enc = encodeURIComponent(source);
    let u = `${origin}/?pkg=${enc}`;
    if (layoutParam) u += `&layout=${layoutParam}`;
    if (tSec) u += `&t=${tSec}`;
    return u;
  };
  const shareUrl = appLink();
  const linkFor = (a: Annotation) => appLink(Math.max(0, (a.timeNs - input.startNs) / 1e9).toFixed(3));

  const rows = [...input.annotations]
    .sort((a, b) => a.timeNs - b.timeNs)
    .map(
      (a, i) => `
      <tr>
        <td class="idx">${i + 1}</td>
        <td class="t"><a ${source?'href="'+esc(linkFor(a))+'"':""}>${rel(a.timeNs)}s${a.t1Ns !== undefined ? `~${rel(a.t1Ns)}s` : ""}</a></td>
        <td class="note">${esc(a.note || t("report.noNote"))}${a.t1Ns !== undefined ? ` <span style="color:#4f9cf9">${t("report.rangeTag")}</span>` : ""}</td>
        <td class="pos">${a.position ? a.position.map((v) => v.toFixed(2)).join(", ") : "—"}</td>
        <td class="created">${new Date(a.createdAt).toLocaleString()}</td>
      </tr>`,
    )
    .join("");

  const layoutJson = input.layout ? shareLayoutJson(input.layout, 2) : "{}";

  return `<!DOCTYPE html>
<html lang="${getLang() === "zh" ? "zh-CN" : getLocale()}">
<head>
<meta charset="utf-8">
<title>${t("report.title", { name: esc(source.split("/").filter(Boolean).pop() ?? "package") })}</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; padding: 32px; background: #0d0f12; color: #cdd6e4;
         font-family: system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.6; }
  h1 { font-size: 20px; margin: 0 0 4px; color: #e6e9ef; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .5px; color: #565d6b;
       margin: 28px 0 10px; border-bottom: 1px solid #232732; padding-bottom: 6px; }
  .meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
  .card { background: #16181d; border: 1px solid #232732; border-radius: 6px; padding: 10px 14px; }
  .card .k { font-size: 10px; color: #565d6b; text-transform: uppercase; }
  .card .v { font-size: 15px; color: #e6e9ef; font-family: ui-monospace, monospace; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th { text-align: left; color: #565d6b; font-weight: normal; font-size: 10px;
       text-transform: uppercase; padding: 6px 8px; border-bottom: 1px solid #232732; }
  td { padding: 6px 8px; border-bottom: 1px solid #14171d; vertical-align: top; }
  td.idx { color: #565d6b; width: 36px; }
  td.t a { color: #4f9cf9; text-decoration: none; font-family: ui-monospace, monospace; }
  td.pos, td.created { color: #8b93a1; font-family: ui-monospace, monospace; font-size: 11px; }
  .empty { color: #565d6b; font-style: italic; }
  pre { background: #16181d; border: 1px solid #232732; border-radius: 6px; padding: 12px;
        overflow: auto; font-size: 11px; color: #8b93a1; max-height: 320px; }
  .link { word-break: break-all; font-family: ui-monospace, monospace; font-size: 11px;
          background: #16181d; border: 1px solid #232732; border-radius: 6px; padding: 10px; }
  footer { margin-top: 32px; color: #3d4450; font-size: 10px; }
</style>
</head>
<body>
  <h1>${t("report.heading")}</h1>
  <div style="font-size: 12px; color: #8b93a1; margin-bottom: 20px;">${esc(source||t("ux.shareBlocked"))}</div>

  <h2>${t("report.overview")}</h2>
  <div class="meta">
    <div class="card"><div class="k">${t("report.duration")}</div><div class="v">${dur}s</div></div>
    <div class="card"><div class="k">${t("report.tracks")}</div><div class="v">${input.trackCount}</div></div>
    <div class="card"><div class="k">${t("report.channels")}</div><div class="v">${input.channelCount}</div></div>
    <div class="card"><div class="k">${t("report.messages")}</div><div class="v">${input.messageCount.toLocaleString()}</div></div>
    <div class="card"><div class="k">${t("report.annotations")}</div><div class="v">${input.annotations.length}</div></div>
  </div>

  <h2>${t("report.annotationsCount", { count: input.annotations.length })}</h2>
  ${
    input.annotations.length === 0
      ? `<div class="empty">${t("report.empty")}</div>`
      : `<table>
    <thead><tr><th>#</th><th>${t("report.colTime")}</th><th>${t("report.colNote")}</th><th>${t("report.colPos")}</th><th>${t("report.colCreated")}</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`
  }

  <h2>${t("report.reproLayout")}</h2>
  <div class="link">${esc(shareUrl||t("ux.shareBlocked"))}</div>
  <div style="font-size: 11px; color: #565d6b; margin-top: 6px;">
    ${t("report.reproHint")}
  </div>

  <h2>${t("report.layoutData")}</h2>
  <pre>${esc(layoutJson)}</pre>

  <footer>${t("report.generatedBy")}${input.generatedAt ? ` · ${esc(input.generatedAt)}` : ""}</footer>
</body>
</html>`;
}

/** 触发下载（离线单文件）。 */
export function downloadReport(input: ReportInput) {
  const html = buildReportHtml(input);
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  const name = ((shareable(input.pkgUrl)?input.pkgUrl:"").split("/").filter(Boolean).pop() ?? "package").replace(/\.xvp$/, "");
  a.download = `${name}-review-report.html`;
  a.click();
  URL.revokeObjectURL(a.href);
}
