/**
 * 批量转换 GUI（C15，仅桌面端）：选目录 → 扫描录制（.mcap / .bag / .db3）→ 原生转换 → 结果列表。
 * 复用 Rust xv-convert 核心（非 wasm），支持视频转码参数与并发/断点续跑。
 */
import { t } from "./i18n";
import { CopyCommand } from "./QuickStart";
import { useState } from "react";
import { isDesktop, scanRecordings, convertBatch, convertCancel, desktopPickPath, type RecordingFileInfo } from "./tauri-bridge";
import { Button } from "./ui/Button";
import { Icon } from "./ui/Icon";

/** 码率档位的默认参数，与 `xv_convert::VideoProfile::defaults` 保持一致（crates/xv-convert/src/lib.rs）。 */
const PROFILE_DEFAULTS: Record<string, { crf: number; preset: string; maxWidth: number | null }> = {
  archival: { crf: 18, preset: "slow", maxWidth: null },
  standard: { crf: 24, preset: "medium", maxWidth: null },
  bandwidth: { crf: 26, preset: "medium", maxWidth: 640 },
  tiny: { crf: 28, preset: "fast", maxWidth: 480 },
};

export function BatchConvertPanel({ onShowGuide }: { onShowGuide: () => void }) {
  const [inDir, setInDir] = useState("");
  const [outDir, setOutDir] = useState("");
  const [files, setFiles] = useState<RecordingFileInfo[]>([]);
  const [video, setVideo] = useState(false);
  const [profile, setProfile] = useState("standard");
  const [crf, setCrf] = useState(24);
  const [preset, setPreset] = useState("medium");
  const [maxWidth, setMaxWidth] = useState<number | null>(null);
  const [jpegPolicy, setJpegPolicy] = useState<"keep" | "transcode">("keep");
  const [gop, setGop] = useState(2);
  const [jobs, setJobs] = useState(4);
  const [force, setForce] = useState(false);
  // ffmpeg 可执行文件（安装包不捆绑）：记住上回填的
  const [ffmpeg, setFfmpeg] = useState(() => localStorage.getItem("xv-ffmpeg") ?? "");
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<
    { input: string; output: string; ok: boolean; skipped?: boolean; messages?: number; error?: string }[]
  >([]);
  const [error, setError] = useState("");
  // G3：进度（done/total）与取消态
  const [progress, setProgress] = useState<{ done: number; total: number; phase: string } | null>(null);
  const [cancelled, setCancelled] = useState(false);

  // 选档位 = 把 CRF / preset / 最大宽度换成这一档的默认值，之后仍可单独改
  const chooseProfile = (name: string) => {
    const d = PROFILE_DEFAULTS[name];
    setProfile(name);
    setCrf(d.crf);
    setPreset(d.preset);
    setMaxWidth(d.maxWidth);
  };

  if (!isDesktop()) {
    return (
      <section className="xv-batch-web">
        <p>{t("batch.intro")}</p>
        <CopyCommand command={t("app.stepBatchCmd")} label={t("app.quickStartMore")} />
        <Button icon="info" onClick={onShowGuide}>{t("app.quickStartTitle")}</Button>
      </section>
    );
  }

  const pick = async (setter: (v: string) => void) => {
    // 原生目录对话框（经壳的 pick_open_path 命令；失败就手输）
    try {
      const p = await desktopPickPath("dir");
      if (p) setter(p);
    } catch {
      /* 手输 */
    }
  };

  const doScan = async () => {
    setError("");
    try {
      setFiles(await scanRecordings(inDir));
    } catch (e) {
      setError(String(e).slice(0, 160));
    }
  };

  const doConvert = async () => {
    setRunning(true);
    setError("");
    setResults([]);
    setCancelled(false);
    setProgress(null);
    try {
      const r = await convertBatch(
        inDir,
        outDir,
        { video, crf, preset, gop, codec: "hevc", maxWidth, jpegPolicy, force, jobs, ffmpeg },
        (p) => {
          if (p.phase === "start" || p.phase === "file-done") {
            setProgress({ done: p.done ?? 0, total: p.total ?? 0, phase: p.phase });
          } else if (p.phase === "cancelled") {
            setCancelled(true);
            setProgress({ done: p.done ?? 0, total: p.total ?? 0, phase: p.phase });
          } else if (p.phase === "done") {
            setProgress({ done: p.done ?? 0, total: p.total ?? 0, phase: p.phase });
          }
        },
      );
      setResults(r.results);
    } catch (e) {
      setError(String(e).slice(0, 200));
    } finally {
      setRunning(false);
    }
  };

  const doCancel = async () => {
    try {
      await convertCancel();
    } catch {
      /* 桌面命令缺失时忽略 */
    }
  };

  return (
    <div style={{ padding: "var(--xv-space-16)", display: "flex", flexDirection: "column", gap: "var(--xv-space-12)", height: "100%", overflowY: "auto", background: "var(--xv-bg)" }}>
      <div style={{ fontSize: "var(--xv-font-size-sm)", color: "var(--xv-text)" }}>{t("batch.title")}</div>
      <div style={{ display: "flex", gap: "var(--xv-space-6)" }}>
        <input value={inDir} onChange={(e) => setInDir(e.target.value)} placeholder={t("batch.inDirPlaceholder")} className="xv-input" style={{ flex: 1 }} />
        <Button size="sm" onClick={() => pick(setInDir)}>{t("batch.browse")}</Button>
        <Button size="sm" onClick={doScan} disabled={!inDir}>{t("batch.scan")}</Button>
      </div>
      <div style={{ display: "flex", gap: "var(--xv-space-6)" }}>
        <input value={outDir} onChange={(e) => setOutDir(e.target.value)} placeholder={t("batch.outDirPlaceholder")} className="xv-input" style={{ flex: 1 }} />
        <Button size="sm" onClick={() => pick(setOutDir)}>{t("batch.browse")}</Button>
      </div>
      <div style={{ display: "flex", gap: "var(--xv-space-12)", alignItems: "center", flexWrap: "wrap", fontSize: "var(--xv-font-size-xs)", color: "var(--xv-text-mid)" }}>
        <label style={{ display: "flex", gap: "var(--xv-space-4)", alignItems: "center" }}>
          <input type="checkbox" checked={video} onChange={(e) => setVideo(e.target.checked)} /> {t("batch.videoTranscode")}
        </label>
        <label>{t("batch.profile")}
          <select className="xv-select" value={profile} onChange={(e) => chooseProfile(e.target.value)}>
            {(["archival", "standard", "bandwidth", "tiny"] as const).map((v) => <option key={v} value={v}>{t(`batch.${v}`)}</option>)}
          </select>
        </label>
        <label>CRF <input className="xv-input" type="number" value={crf} onChange={(e) => setCrf(Number(e.target.value))}  style={{width: 52}} /></label>
        <label>{t("batch.preset")}
          <select className="xv-select" value={preset} onChange={(e) => setPreset(e.target.value)} >
            {(["ultrafast", "fast", "medium", "slow"] as const).map((v) => <option key={v} value={v}>{t(`batch.${v}`)}</option>)}
          </select>
        </label>
        <label>{t("batch.maxWidth")} <input className="xv-input" type="number" min={2} step={2} placeholder={t("batch.maxWidthAny")} value={maxWidth ?? ""} onChange={(e) => setMaxWidth(e.target.value === "" ? null : Number(e.target.value))}  style={{width: 64}} /></label>
        <label>GOP <input className="xv-input" type="number" step="0.5" value={gop} onChange={(e) => setGop(Number(e.target.value))}  style={{width: 52}} />s</label>
        <label>{t("batch.jpegImages")}
          <select className="xv-select" value={jpegPolicy} onChange={(e) => setJpegPolicy(e.target.value as "keep" | "transcode")}>
            <option value="keep">{t("batch.jpegKeep")}</option>
            <option value="transcode">{t("batch.jpegTranscode")}</option>
          </select>
        </label>
        <label>{t("batch.jobs")} <input className="xv-input" type="number" value={jobs} onChange={(e) => setJobs(Number(e.target.value))}  style={{width: 48}} /></label>
        <label style={{ display: "flex", gap: "var(--xv-space-4)", alignItems: "center" }}>
          <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> {t("batch.overwriteDone")}
        </label>
      </div>
      {/* 视频转码要 ffmpeg，安装包不捆绑：可以指到别处的可执行文件 */}
      {video && (
        <div style={{ display: "flex", gap: "var(--xv-space-6)", alignItems: "center", fontSize: "var(--xv-font-size-xs)", color: "var(--xv-text-mid)" }}>
          <span>{t("batch.ffmpegPath")}</span>
          <input
            value={ffmpeg}
            onChange={(e) => {
              setFfmpeg(e.target.value);
              localStorage.setItem("xv-ffmpeg", e.target.value);
            }}
            placeholder={t("batch.ffmpegPathPlaceholder")}
            className="xv-input"
            style={{ flex: 1 }}
          />
        </div>
      )}
      {files.length > 0 && (
        <div style={{ fontSize: "var(--xv-font-size-xs)", color: "var(--xv-text-dim)" }}>
          {t("batch.foundSummary", { count: files.length, mb: (files.reduce((a, b) => a + b.size, 0) / 1024 / 1024).toFixed(0) })}
        </div>
      )}
      {running && progress && (
        <div data-batch-progress="1" style={{ display: "flex", gap: "var(--xv-space-6)", alignItems: "center", fontSize: "var(--xv-font-size-xs)", color: "var(--xv-text-mid)" }}>
          <div style={{ flex: 1, minWidth: 120, height: 6, background: "var(--xv-bg-elevated)", borderRadius: 3, overflow: "hidden" }}>
            <div
              style={{
                width: `${progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0}%`,
                height: "100%",
                background: cancelled ? "var(--xv-warn)" : "var(--xv-accent-strong)",
                transition: "width 120ms",
              }}
            />
          </div>
          <span style={{ fontFamily: "var(--xv-font-mono)" }}>
            {cancelled ? t("batch.cancelledPrefix") : ""}{progress.done}/{progress.total}
          </span>
        </div>
      )}
      {running && (
        <Button size="sm" onClick={() => void doCancel()} title={t("batch.cancelTitle")}>
          {t("settings.cancel")}
        </Button>
      )}
      <Button variant="primary" size="sm" onClick={doConvert} disabled={!inDir || !outDir || running || files.length === 0}>
        {running ? t("batch.converting") : t("batch.startConvert", { count: files.length })}
      </Button>
      {error && <div style={{ color: "var(--xv-danger)", fontSize: "var(--xv-font-size-sm)" }}>{error}</div>}
      {!running && results.some((r) => !r.ok && /ffmpeg/.test(r.error ?? "")) && (
        <div style={{ color: "var(--xv-warn)", fontSize: "var(--xv-font-size-xs)" }}>{t("batch.ffmpegMissing")}</div>
      )}
      <div style={{ flex: 1, overflowY: "auto", fontSize: "var(--xv-font-size-xs)", fontFamily: "var(--xv-font-mono)" }}>
        {results.map((r, i) => (
          <div key={i} style={{ padding: "var(--xv-space-4) 0", borderBottom: "1px solid var(--xv-border-subtle)", color: r.ok ? "var(--xv-text-mid)" : "var(--xv-danger)" }}>
            {r.ok ? (
              r.skipped ? (
                t("batch.skippedPrefix")
              ) : (
                <Icon name="check" size={13} className="xv-result-mark" />
              )
            ) : (
              <Icon name="close" size={13} className="xv-result-mark" />
            )}
            {r.input.split("/").pop()}
            {r.ok && !r.skipped && t("batch.withMessages", { messages: r.messages })}
            {!r.ok && ` — ${r.error}`}
          </div>
        ))}
      </div>
    </div>
  );
}
