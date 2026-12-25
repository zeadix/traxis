import { PanelStatus } from "./panels/PanelStatus";
import { TopicSelect } from "./ui/TopicSelect";
import { missingTf } from "./wasm";
/**
 * TF 坐标系窗口（B7）：树形显示帧层级 + 每帧位姿/年龄 + fixed frame 选择。
 * 对标 Foxglove 3D 设置里的 TF 侧栏，但独立成窗（可单独布局）。
 */
import { getLocale, t } from "./i18n";
import { visualFeedback } from "./scene/feedback";
import { useEffect, useRef, useState } from "react";
import { Icon } from "./ui/Icon";
import type { DataSource } from "./datasource";
import { isTfChannel, useTfSelection } from "./panels/registry";

export interface TFWindowProps {
  ds: DataSource | null;
  channels: { id: number; topic: string; encoding: string; kind?: string; schemaName?: string }[];
  timeNs: number;
}

interface FrameInfo {
  parent: string;
  ageNs: number;
  mat4: number[];
  isStatic?: boolean;
}

export function TFWindow({ ds, channels, timeNs }: TFWindowProps) {
  const lang = getLocale();
  // TF 变换流：默认全部 TF 通道合并（ROS 的 /tf 与 /tf_static），也可以只选一个
  const tfSelection = useTfSelection(channels);
  const tfIds = tfSelection.ids;
  const tfKey = tfSelection.key;
  const staticEdges = useRef<{ds: DataSource; key: string; byChild: Map<string,{parent:string; stamp:number}>} | null>(null);
  const [fixed, setFixed] = useState("");
  const [frames, setFrames] = useState<Record<string, FrameInfo>>({});
  const [resolvedFixed, setResolvedFixed] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    setError("");
    setWarnings([]);
    setResolvedFixed("");
    if (!ds || tfIds.length === 0 || !ds.tf_snapshot_multi) {
      staticEdges.current = null;
      setFrames({});
      return;
    }
    try {
      const s = JSON.parse(ds.tf_snapshot_multi(Uint16Array.from(tfIds), timeNs, fixed, 4)) as {
        fixed: string;
        warnings: string[];
        frames: Record<string, FrameInfo>;
      };
      // Static transforms remain valid for the recording. Check the actual edge and timestamp
      // so a newer dynamic replacement never inherits the static flag.
      const ids = channels.filter(c => tfIds.includes(c.id) && /(^|\/)tf_static$/i.test(c.topic)).map(c => c.id);
      if (ids.length && ds.kind === "xvp") {
        try {
          const key = ids.map(id => id + "@" + (ds.latest_log_time?.(id, timeNs) ?? timeNs)).join(",");
          if (staticEdges.current?.ds !== ds || staticEdges.current.key !== key) {
            const snapshot = JSON.parse(ds.tf_snapshot_multi(Uint16Array.from(ids),timeNs,"",4)) as {frames:Record<string,FrameInfo>};
            const byChild = new Map<string,{parent:string; stamp:number}>();
            for (const [child,frame] of Object.entries(snapshot.frames)) {
              if (frame.parent) byChild.set(child,{parent:frame.parent,stamp:timeNs-frame.ageNs});
            }
            staticEdges.current = {ds,key,byChild};
          }
          for (const [child,frame] of Object.entries(s.frames)) {
            const edge = staticEdges.current.byChild.get(child);
            if (edge && frame.parent === edge.parent && edge.stamp === timeNs-frame.ageNs) frame.isStatic = true;
          }
        } catch { staticEdges.current = null; }
      } else staticEdges.current = null;
      setFrames(s.frames);
      setResolvedFixed(s.fixed);
      setWarnings(s.warnings ?? []);
      setError("");
    } catch (e) {
      setFrames({});
      const reason = String(e).replace("Error:", "").trim();
      setError(missingTf(reason) ? "" : reason.slice(0, 110));
    }
  }, [ds, channels, tfKey, timeNs, fixed, lang]);

  // 构建树：root（parent 为空）→ children
  const names = Object.keys(frames);
  const children = new Map<string, string[]>();
  for (const n of names) {
    const p = frames[n].parent;
    if (!p || !frames[p]) continue;
    children.set(p, [...(children.get(p) ?? []), n]);
  }
  const roots = names.filter((n) => !frames[n].parent || !frames[frames[n].parent]);

  const renderNode = (name: string, depth: number): React.ReactNode => {
    const f = frames[name];
    const kids = children.get(name) ?? [];
    const ageMs = f.ageNs / 1e6;
    return (
      <div key={name}>
        <div
          style={{
            display: "flex",
            gap: "var(--xv-space-8)",
            alignItems: "center",
            // 缩进表示层级。只能用这一个简写：另写 paddingLeft 会被它盖掉，整棵树就齐平了
            padding: `2px 0 2px ${10 + depth * 14}px`,
            fontSize: "var(--xv-font-size-xs)",
            fontFamily: "var(--xv-font-mono)",
            borderBottom: "1px solid var(--xv-border-subtle)",
          }}
        >
          <span className="xv-frame-name" title={name} style={{ color: name === resolvedFixed ? "var(--xv-accent-strong)" : "var(--xv-text-mid)", flex: 1 }}>
            {depth > 0 ? "└ " : ""}
            {name}
            {name === resolvedFixed && <span style={{ color: "var(--xv-text-faint)" }}> ({t("tf.fixed")})</span>}
          </span>
          <span className="xv-frame-age" data-stale={!f.isStatic && ageMs > 500} data-static={!!f.isStatic}>
            {f.isStatic ? t("tf.static") : <>{ageMs > 500 && <strong>{t("tf.stale")}</strong>}{ageMs.toFixed(0)}ms</>}
          </span>
          <span className="xv-frame-transform" style={{ color: "var(--xv-text-faint)", width: 150, textAlign: "right", overflow: "hidden", whiteSpace: "nowrap" }}>
            t({f.mat4[12].toFixed(1)}, {f.mat4[13].toFixed(1)}, {f.mat4[14].toFixed(1)})
          </span>
        </div>
        {kids.map((k) => renderNode(k, depth + 1))}
      </div>
    );
  };

  return (
    <div className="xv-tf-tree" style={{ padding: "var(--xv-space-8)", height: "100%", display: "flex", flexDirection: "column", background: "var(--xv-bg)" }}>
      <div style={{ display: "flex", gap: "var(--xv-space-6)", marginBottom: "var(--xv-space-6)", flexWrap: "wrap" }}>
        <TopicSelect
          className="xv-select"
          aria-label={t("settings.topic")}
          value={tfSelection.value}
          onChange={(e) => tfSelection.set(e.target.value)}
          style={{ maxWidth: 200 }}
          data-tf-channel
        >
          <option value="off">{t("panel.imageOff")}</option>
          {/* 选项只取决于包里有几个 TF 通道：切到单个通道之后还要能切回「全部」 */}
          {tfSelection.count > 1 && (
            <option value="all">
              {t("scene3d.tfAllChannels", { n: tfSelection.count })}
            </option>
          )}
          {channels.filter(isTfChannel)
            .filter((c) => c.kind !== "video")
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.topic}
              </option>
            ))}
        </TopicSelect>
        <select
          className="xv-select"
          disabled={!names.length && !fixed} aria-label={t("tf.fixed")}
          value={fixed}
          onChange={(e) => setFixed(e.target.value)}
          
        >
          <option value="">{t("tf.autoRoot", { frame: resolvedFixed || "—" })}</option>
          {names.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <span style={{ fontSize: "var(--xv-font-size-xs)", color: "var(--xv-text-dim)" }}>{t("tf.frameCount", { n: names.length })}</span>
      </div>
      <PanelStatus message={visualFeedback(error)} />
      {warnings.map((w) => (
        <div key={w} className="xv-note xv-note--warn">
          <Icon name="warning" size={13} /> {visualFeedback(w)}
        </div>
      ))}
      <div style={{ flex: 1, overflowY: "auto" }}>
        {roots.length === 0 && !error && <div style={{ color: "var(--xv-text-faint)", fontSize: "var(--xv-font-size-sm)" }}>{t("tf.noData")}</div>}
        {roots.map((r) => renderNode(r, 0))}
      </div>
    </div>
  );
}
