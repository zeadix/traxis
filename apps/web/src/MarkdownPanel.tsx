/**
 * Markdown 面板（V3）：渲染一段随布局保存的 Markdown，用于运行手册 / 轮岗交接 / 标注说明。
 *
 * 内容来自面板设置（设置抽屉或 layout.json 的 settings.markdown）；轻量渲染器只认
 * 常用语法：标题、粗体/斜体/行内代码、代码块、列表、链接、分隔线。不认的行按纯文本
 * 原样转义输出——面板不做 HTML 注入面。
 */
import { t } from "./i18n";
import { useMemo } from "react";

/** 行级渲染：返回 HTML 字符串（内容全部转义） */
function renderMarkdown(src: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (s: string): string => {
    let out = esc(s);
    out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
    out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, text: string, href: string) => {
      const safe = /^https?:\/\//.test(href) ? href : "#";
      return `<a href="${safe}" target="_blank" rel="noreferrer">${text}</a>`;
    });
    return out;
  };
  const lines = src.split("\n");
  const out: string[] = [];
  let inCode = false;
  let code: string[] = [];
  let listOpen: "ul" | "ol" | null = null;
  const closeList = () => {
    if (listOpen) {
      out.push(`</${listOpen}>`);
      listOpen = null;
    }
  };
  for (const line of lines) {
    if (line.trimStart().startsWith("```")) {
      if (inCode) {
        out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
        code = [];
        inCode = false;
      } else {
        closeList();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      code.push(line);
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      closeList();
      const level = Math.min(4, h[1].length) + 1;
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
      continue;
    }
    if (/^\s*---+\s*$/.test(line)) {
      closeList();
      out.push("<hr/>");
      continue;
    }
    const ul = /^\s*[-*]\s+(.*)$/.exec(line);
    if (ul) {
      if (listOpen !== "ul") {
        closeList();
        out.push('<ul>');
        listOpen = "ul";
      }
      out.push(`<li>${inline(ul[1])}</li>`);
      continue;
    }
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ol) {
      if (listOpen !== "ol") {
        closeList();
        out.push('<ol>');
        listOpen = "ol";
      }
      out.push(`<li>${inline(ol[1])}</li>`);
      continue;
    }
    if (line.trim() === "") {
      closeList();
      continue;
    }
    closeList();
    out.push(`<p>${inline(line)}</p>`);
  }
  if (inCode) out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
  closeList();
  return out.join("\n");
}

export function MarkdownPanel({ settings, onSettingChange }: { settings?: Record<string, unknown>; onSettingChange?: (key: string, value: unknown) => void }) {
  const src = typeof settings?.markdown === "string" ? (settings.markdown as string) : "";
  const mode = settings?.editor ?? "split";
  const html = useMemo(() => renderMarkdown(src), [src]);
  return (
    <div className="xv-markdown" data-markdown-panel="" style={{ width: "100%", height: "100%", overflowY: "auto", padding: "var(--xv-space-8)", boxSizing: "border-box" }}>
      <div className="xv-note-modes" role="group" aria-label={t("lab.view")}>
        {(["edit","split","read"] as const).map(m=><button className="xv-btn" key={m}
          aria-pressed={mode===m} onClick={()=>onSettingChange?.("editor",m)}>
          {t(m==="edit"?"desk.write":m==="read"?"desk.read":"desk.split")}
        </button>)}
      </div>
      <div className="xv-note-content" data-mode={mode}>
      {mode!=="read" && (
      <textarea
        aria-label={t("markdown.editAria")}
        title={t("markdown.editAria")}
        value={src}
        onChange={(e) => onSettingChange?.("markdown", e.target.value)}
        style={{ marginTop: "var(--xv-space-8)", width: "100%", minHeight: 120, fontFamily: "var(--xv-font-mono)", fontSize: "var(--xv-font-size-2xs)" }}
        className="xv-input"
        placeholder={t("markdown.editPlaceholder")}
      />)}
      {mode!=="edit" && (src ? <article dangerouslySetInnerHTML={{__html:html}}/> :
        <button className="xv-btn" onClick={()=>onSettingChange?.("editor","edit")}>{t("markdown.editAria")}</button>)}
      </div>
    </div>
  );
}
