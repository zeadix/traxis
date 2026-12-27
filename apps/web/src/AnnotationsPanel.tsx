/** 审查点标注面板（J3）：点/区间打点 / 跳转 / 深链复制 / 编辑备注 / 删除 / sidecar 导入导出 / 报告。 */
import { t } from "./i18n";
import { lazy, Suspense, useRef, useState } from "react";
import type { Annotation } from "./annotations";
import {shareable} from "./catalog";
import { annotationDeepLink } from "./annotations";
import { Button } from "./ui/Button";

const ReportControls=lazy(()=>import("./timeline/ReportControls"));

export interface AnnotationsPanelProps {
  status?: "local" | "saved" | "pending" | "failed" | "memory";
  annotations: Annotation[];
  startNs: number;
  /** 当前播放头（区间打点两端都用它） */
  timeNs: number;
  /** 包地址（深链构造用） */
  pkgUrl?: string;
  onChange: (next: Annotation[]) => void;
  onSeek: (timeNs: number) => void;
  onAddHere: (note: string) => void;
  /** 区间事件：[from, to]（ns），播放头推进到 to 时点「区间止」生成 */
  onAddInterval: (fromNs: number, toNs: number, note: string) => void;
  /** 导出审查报告（单文件 HTML） */
  onExportReport?: (options:import("./report").ReportOptions) => void;
}

export function AnnotationsPanel({ status, annotations, startNs, timeNs, pkgUrl, onChange, onSeek, onAddHere, onAddInterval, onExportReport }: AnnotationsPanelProps) {
  const [deleted, restore] = useState<Annotation[]>([]);
  const [note, setNote] = useState("");
  /** 区间打点两段式：第一次点下记起点，第二次点下生成区间 */
  const [rangeFrom, setRangeFrom] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const rel = (t: number) => ((t - startNs) / 1e9).toFixed(2) + "s";

  const doPoint = () => {
    onAddHere(note);
    setNote("");
  };
  const doRange = () => {
    if (rangeFrom === null) {
      setRangeFrom(timeNs); // 区间起 = 当前播放头
    } else {
      onAddInterval(rangeFrom, Math.max(timeNs, rangeFrom + 1), note); // 区间止 = 当前播放头
      setRangeFrom(null);
      setNote("");
    }
  };
  const importFile = async (f: File) => {
    try {
      const list = JSON.parse(await f.text()) as Annotation[];
      if (Array.isArray(list)) onChange(list);
    } catch {
      /* 非法文件忽略 */
    }
  };

  return (
    <div style={{ padding: "var(--xv-space-12)", display: "flex", flexDirection: "column", gap: "var(--xv-space-8)", height: "100%", overflowY: "auto" }}>
      <div style={{ fontSize: "var(--xv-font-size-sm)", color: "var(--xv-text-mid)" }}>{t("annot.title")}</div>
      {status && <span role="status">{t(("ux."+status) as import("./i18n").StringKey)}</span>}
      {!!deleted.length && <Button size="sm" onClick={()=>{
        onChange([...annotations, ...deleted.filter(d=>!annotations.some(a=>a.id===d.id))]);
        restore([]);
      }}>{t("ux.undo")}</Button>}
      <div style={{ display: "flex", gap: "var(--xv-space-6)" }}>
        <input
          className="xv-input"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t("annot.notePlaceholder")}
          style={{ flex: 1 }}
        />
        <Button size="sm" onClick={doPoint} data-annot="point">{t("annot.addPoint")}</Button>
        <Button
          size="sm"
          onClick={doRange}
          data-annot="range"
          title={rangeFrom === null ? t("annot.rangeStartTitle") : t("annot.rangeEndTitle")}
        >
          {rangeFrom === null ? t("annot.rangeStart") : t("annot.rangeEnd")}
        </Button>
      </div>
      <div style={{ display: "flex", gap: "var(--xv-space-6)", flexWrap: "wrap" }}>
        <Button
          size="sm"
          data-annot="export"
          disabled={annotations.length === 0}
          onClick={() => {
            const blob = new Blob([JSON.stringify(annotations, null, 2)], { type: "application/json" });
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = "annotations.json";
            a.click();
            URL.revokeObjectURL(a.href);
          }}
          title={t("annot.exportJsonTitle")}
        >
          {t("annot.exportJson")}
        </Button>
        <Button size="sm" data-annot="import" onClick={() => fileRef.current?.click()} title={t("annot.importJsonTitle")}>
          {t("annot.importJson")}
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importFile(f);
            e.target.value = "";
          }}
        />
        <Button size="sm" disabled={annotations.length === 0} onClick={() => {
          const name = pkgUrl?.split(/[?#]/)[0].split("/").filter(Boolean).pop() || "—";
          if (window.confirm(t("ux.erase", {name, n:annotations.length}))) { restore(annotations); onChange([]); }
        }}>
          {t("annot.clear")}
        </Button>
      </div>
      {onExportReport && <Suspense fallback={null}><ReportControls generate={onExportReport}/></Suspense>}
      {annotations.length === 0 && <div style={{ fontSize: "var(--xv-font-size-xs)", color: "var(--xv-text-faint)" }}>{t("annot.empty")}</div>}
      {[...annotations]
        .sort((a, b) => a.timeNs - b.timeNs)
        .map((a) => (
          <div key={a.id} style={{ border: "1px solid var(--xv-border)", borderRadius: "var(--xv-radius-sm)", padding: "var(--xv-space-4) var(--xv-space-8)", display: "flex", gap: "var(--xv-space-6)", alignItems: "center" }}>
            <Button size="sm" onClick={() => onSeek(a.timeNs)} title={t("annot.seekTitle")}>
              {a.t1Ns !== undefined ? `${rel(a.timeNs)}~${rel(a.t1Ns)}` : rel(a.timeNs)}
            </Button>
            {a.t1Ns !== undefined && (
              <span style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-series-2)" }}>{t("annot.interval")}</span>
            )}
            <input
              className="xv-input"
              value={a.note}
              onChange={(e) => onChange(annotations.map((x) => (x.id === a.id ? { ...x, note: e.target.value } : x)))}
              style={{ flex: 1, color: "var(--xv-text-mid)" }}
            />
            {pkgUrl && (
              <Button
                size="sm"
                disabled={!shareable(pkgUrl)} title={t(shareable(pkgUrl)?"annot.copyLinkTitle":"lab.localOnly")}
                onClick={() => {
                  void navigator.clipboard.writeText(annotationDeepLink(pkgUrl, startNs, a)).catch(() => {});
                }}
              >
                {t("annot.copyLink")}
              </Button>
            )}
            <Button size="sm" onClick={() => {restore([a]); onChange(annotations.filter((x) => x.id !== a.id));}}>{t("panel.delete")}</Button>
          </div>
        ))}
    </div>
  );
}
