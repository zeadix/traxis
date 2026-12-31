import { modelTitle } from "./models/modelText";
import {PluginFields} from "./extensions/ShellExtensions";
import { mediaPreference } from "./gpu/useMediaSurface";
import {lazy,Suspense} from "react";
import { calibrationChannel } from "./panels/wallPlan";
import { WallSettings } from "./panels/WallSettings";
import { TopicSelect } from "./ui/TopicSelect";
/**
 * 面板设置（schema 驱动）：显示当前选中面板的全部可配置项。
 * 点面板即切换到这里；`,` 随时打开。字段类型见 registry 的 SettingField——
 * 通用字段（开关、下拉、多选、数值、文本、颜色、曲线列表）都在这里渲染，
 * 值直接写进 instance.settings[key]（随布局持久化）。复合项如 3D 外观、场景通道
 * 由各自的编辑器维护，和通用字段共用同一个面板配置入口。
 */
import {
  panelTitle,
  PANEL_SETTINGS_SCHEMA,
  plotSeriesOf,
  settingValue,
  visibilityOf,
  channelCandidates, hasTopicBinding,
  isSceneChannel,
  sceneChannelsOf,
  type ChannelLike,
  type PanelInstance,
  type SettingField,
  type Visibility3D,
} from "./panels/registry";
import {LayerTree} from "./panels/LayerTree";
import { Button } from "./ui/Button";
import { Icon } from "./ui/Icon";
import { t } from "./i18n";
import { hasAppearance } from "./telemetry/appearance";
import {availableType} from "./pro/signals";
import {supportsInstrument,type DemoId} from "./telemetry/projects";

export interface SettingsDrawerProps {
  demoProject?:DemoId;
  wallCatalog: import("./panels/wallPlan").CameraCatalog;
  instance: PanelInstance | null;
  channels: ChannelLike[];
  /** 修改面板绑定的 topic（通道） */
  onBindChange?: (instanceId: string, channelId: number | null) => void;
  onVisibilityChange: (instanceId: string, key: keyof Visibility3D, value: boolean) => void;
  onSceneChannelsChange: (instanceId: string, channels: number[]) => void;
  /** 写一个通用设置值（schema 字段的回调） */
  onSettingChange: (instanceId: string, key: string, value: unknown) => void;
  onDeselect: () => void;
}


const rowLabel = { fontSize: "var(--xv-font-size-sm)", color: "var(--xv-text-mid)" } as const;

/** 曲线的颜色按顺序取序列色（与 PlotPanel 的 PALETTE 同一套；完整字面量列出，令牌门禁才能核对） */
const SERIES_VARS = [
  "var(--xv-series-1)",
  "var(--xv-series-2)",
  "var(--xv-series-3)",
  "var(--xv-series-4)",
  "var(--xv-series-5)",
  "var(--xv-series-6)",
  "var(--xv-series-7)",
  "var(--xv-series-8)",
];

const MapSettings=lazy(()=>import("./map/MapSettings"));
const SceneAppearanceSettings=lazy(()=>import("./scene/AppearanceSettings"));
const AppearanceSettings=lazy(()=>import("./telemetry/AppearanceSettings"));
import {isDriving} from "./driving/catalog";
const DrivingSettings=lazy(()=>import("./driving/Settings"));
const DeviceSettings=lazy(()=>import("./pro/Settings"));

export function SettingsDrawer({
  demoProject,
  wallCatalog,
  instance,
  channels,
  onBindChange,
  onVisibilityChange,
  onSceneChannelsChange,
  onSettingChange,
  onDeselect,
}: SettingsDrawerProps) {
  if (!instance) {
    return (
      <div className="xv-settings-empty" role="status">
        {t("settings.empty")}
      </div>
    );
  }
  const schema = PANEL_SETTINGS_SCHEMA[instance.type] ?? [];
  const vis = visibilityOf(instance);
  const boundChannels = sceneChannelsOf(instance, instance.bindId ?? null);
  const sceneable = channels.filter(isSceneChannel);
  const candidates = channelCandidates(instance.type, channels).filter(c=>instance.type!=="video" || c.trackId!=null);
  const set = (key: string, value: unknown) => onSettingChange(instance.id, key, value);
  /** 分组名 → 该组里的字段（保持 schema 顺序） */
  const groups = new Map<Parameters<typeof t>[0], SettingField[]>();
  for (const field of schema) {
    const list = groups.get(field.group) ?? [];
    list.push(field);
    groups.set(field.group, list);
  }

  const renderField = (field: SettingField) => {
    switch (field.type) {
      case "toggle": {
        const scene = instance.type === "scene3d";
        const value = scene ? vis[field.key as keyof Visibility3D] ?? true : instance.settings?.[field.key] === true;
        return (
          <label key={field.key} className="xv-settings-row">
            <span style={rowLabel}>{t(field.label)}</span>
            <input
              type="checkbox"
              className="xv-settings-toggle"
              checked={value}
              onChange={(e) => scene ? onVisibilityChange(instance.id, field.key as keyof Visibility3D, e.target.checked) : set(field.key, e.target.checked)}
            />
          </label>
        );
      }
      case "select": {
        const fallback = instance.type === "gauge" && instance.settings?.indicator ? "indicator" : field.options[0].value;
        const value = settingValue<string>(instance, field.key, fallback);
        return (
          <div key={field.key} className="xv-settings-row">
            <span style={rowLabel}>{t(field.label)}</span>
            <select
              className="xv-select"
              aria-label={t(field.label)}
              value={value}
              onChange={(e) => set(field.key, e.target.value)}
              style={{ maxWidth: 180, flex: "0 1 180px" }}
            >
              {field.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {t(o.label)}
                </option>
              ))}
            </select>
          </div>
        );
      }
      case "multiselect": {
        const value = settingValue<string[]>(instance, field.key, []);
        return (
          <div key={field.key} className="xv-settings-row" style={{ flexDirection: "column", alignItems: "stretch", gap: "var(--xv-space-4)" }}>
            <span style={rowLabel}>{t(field.label)}</span>
            <div role="group" aria-label={t(field.label)} style={{ display: "flex", gap: "var(--xv-space-12)" }}>
              {field.options.map((o) => (
                <label key={o.value} style={{ display: "flex", alignItems: "center", gap: "var(--xv-space-4)", fontSize: "var(--xv-font-size-sm)", color: "var(--xv-text-mid)", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    className="xv-settings-toggle"
                    checked={value.includes(o.value)}
                    onChange={(e) =>
                      set(field.key, e.target.checked ? [...value, o.value] : value.filter((v) => v !== o.value))
                    }
                  />
                  {t(o.label)}
                </label>
              ))}
            </div>
            {value.length === 0 && (
              <span style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)" }}>{t("settings.filterAll")}</span>
            )}
          </div>
        );
      }
      case "number": {
        const value = settingValue<number>(instance, field.key, field.min ?? 0);
        return (
          <div key={field.key} className="xv-settings-row">
            <span style={rowLabel}>{t(field.label)}</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: "var(--xv-space-4)" }}>
              <input
                type="number"
                className="xv-input"
                aria-label={t(field.label)}
              value={value}
                min={field.min}
                max={field.max}
                step={field.step}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) set(field.key, v);
                }}
                style={{ width: 84 }}
              />
              {field.unit && <span style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)" }}>{t(field.unit)}</span>}
            </span>
          </div>
        );
      }
      case "text": {
        const value = settingValue<string>(instance, field.key, "");
        return (
          <div key={field.key} className="xv-settings-row">
            <span style={rowLabel}>{t(field.label)}</span>
            <input
              type="text"
              className="xv-input"
              aria-label={t(field.label)}
              value={value}
              placeholder={field.placeholder ? t(field.placeholder) : ""}
              onChange={(e) => set(field.key, e.target.value)}
              style={{ maxWidth: 180, flex: "0 1 180px" }}
            />
          </div>
        );
      }
      case "color": {
        const value = settingValue<string>(instance, field.key, "");
        return (
          <div key={field.key} className="xv-settings-row">
            <span style={rowLabel}>{t(field.label)}</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: "var(--xv-space-6)" }}>
              <input
                type="color"
                value={value || "#f9a04f"}
                onChange={(e) => set(field.key, e.target.value)}
                aria-label={t(field.label)}
                style={{ width: 28, height: 20, padding: 0, border: "1px solid var(--xv-border)", borderRadius: "var(--xv-radius-sm)", background: "none", cursor: "pointer" }}
              />
              <span style={{ fontFamily: "var(--xv-font-mono)", fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)" }}>
                {value || t("settings.default")}
              </span>
              {value && (
                <Button variant="ghost" size="sm" onClick={() => set(field.key, "")} title={`${t("settings.default")}${t("settings.annotateColor")}`}>
                  {t("settings.default")}
                </Button>
              )}
            </span>
          </div>
        );
      }
      case "series":
        return <SeriesEditor key={field.key} instance={instance} channels={channels} onChange={(list) => set(field.key, list)} />;
    }
  };

  return (
    <div
      className="xv-settings-drawer" data-editing={instance.type}
      style={{ width: "100%", height: "100%", background: "var(--xv-bg)", overflowY: "auto", display: "flex", flexDirection: "column" }}
    >
      <div className="xv-settings-target">
        <div>
          <strong>{panelTitle(instance, channels, instance.type === "video"
            ? wallCatalog.sources.flatMap(s => s.track == null ? [] : [s.track]) : undefined)}</strong>
          <small>{t("desk.persist")}</small>
        </div>
        <Button size="sm" variant="ghost" onClick={onDeselect}>{t("desk.deselect")}</Button>
      </div>

      {instance.type === "extension" && <section className="xv-settings-section"><PluginFields ext={String(instance.settings?.extType).split("/")[0]} panel={String(instance.settings?.extType).split("/")[1]} settings={instance.settings} set={set}/></section>}
      {instance.type === "markdown" && <section className="xv-settings-section">
        <textarea className="xv-input xv-note-editor" aria-label={t("markdown.editAria")} value={String(instance.settings?.markdown ?? "")} onChange={e=>set("markdown",e.target.value)} />
      </section>}
      {["wall", "image", "video"].includes(instance.type) && (
        <div className="xv-settings-section">
          <label className="xv-settings-row">
            <span style={rowLabel}>{t("media.renderer")}</span>
            <select className="xv-select" aria-label={t("media.renderer")}
              value={mediaPreference(instance.settings?.mediaRenderer)}
              onChange={event => set("mediaRenderer", event.target.value === "auto" ? undefined : event.target.value)}>
              {(["auto","webgpu","webgl2","2d"] as const).map(mode =>
                <option key={mode} value={mode}>{t(`media.${mode}`)}</option>)}
            </select>
          </label>
        </div>
      )}
      {instance.type === "wall" && <WallSettings key={instance.id} win={instance} catalog={wallCatalog} channels={channels} set={set}/>}
      {hasAppearance(instance.type) && <Suspense fallback={<span>{t("player.loadingHistory")}</span>}>
        <AppearanceSettings type={instance.type} settings={instance.settings} set={set}/>
      </Suspense>}
      {isDriving(instance.type)&&<Suspense fallback={null}>
        <DrivingSettings key={instance.id} win={instance} channels={channels} set={set} bind={id=>onBindChange?.(instance.id,id)}/>
      </Suspense>}
      {availableType(instance.type)&&!supportsInstrument(demoProject,instance.type)&&<Suspense fallback={null}>
        <DeviceSettings key={instance.id} win={instance} channels={channels} set={set} bind={id=>onBindChange?.(instance.id,id)}/>
      </Suspense>}
      {/* 数据绑定（topic） */}
      {instance.type==="map" && <Suspense fallback={<span>{t("player.loadingHistory")}</span>}>
        <MapSettings key={instance.id} win={instance} channels={channels} set={set} bind={id=>onBindChange?.(instance.id,id)}/>
      </Suspense>}
      {instance.type!=="map" && hasTopicBinding(instance.type) && (
        <div className="xv-settings-section">
          <div className="xv-section-title">{t("settings.binding")}</div>
          <div className="xv-settings-row">
            <span style={rowLabel}>{t("settings.topic")}</span>
            <TopicSelect
              aria-label={t("settings.topic")}
              value={instance.bindId ?? ""}
              onChange={(e) => onBindChange?.(instance.id, e.target.value === "" ? null : Number(e.target.value))}
              className="xv-select"
              style={{ maxWidth: 180, flex: "0 1 180px" }}
            >
              <option value="">{t(instance.type === "diagnostics" ? "desk.allSources" : !candidates.length ? "desk.empty" : "settings.unbound")}</option>
              {instance.bindId != null && !candidates.some(c => (instance.type === "video" ? c.trackId : c.id) === instance.bindId) &&
                <option disabled value={instance.bindId}>{t("desk.empty")} · #{instance.bindId}</option>}
              {candidates.map((c) => (
                <option key={c.id} value={instance.type==="video"?c.trackId:c.id}>
                  {c.topic}
                </option>
              ))}
            </TopicSelect>
          </div>
        </div>
      )}

      {(instance.type==="image"||instance.type==="video")&&<div className="xv-settings-section">
        <div className="xv-section-title">{t("lab.overlays")}</div>
        {(["overlay2D","overlayScene","calibChannel"] as const).map(key=><label className="xv-settings-row" key={key}>
          <span style={rowLabel}>{t(key==="overlay2D"?"lab.layer2d":key==="overlayScene"?"image.overlay3d":"lab.calibration")}</span>
          <TopicSelect aria-label={t(key==="overlay2D"?"lab.layer2d":key==="overlayScene"?"image.overlay3d":"lab.calibration")} className="xv-select" value={String(instance.settings?.[key]??"")} onChange={e=>set(key,e.target.value===""?undefined:Number(e.target.value))}>
            <option value="">{t("settings.unbound")}</option>
            {channels.filter(c=>key==="calibChannel"?calibrationChannel(c):c.encoding==="json").map(c=><option key={c.id} value={c.id}>{c.topic}</option>)}
          </TopicSelect>
        </label>)}
      </div>}
      {instance.type === "scene3d" && <div className="xv-settings-section">
        <Button size="sm" data-open-models icon="cube" onClick={()=>{
          const root=document.querySelector<HTMLElement>(`[data-panel-id="${CSS.escape(instance.id)}"]`);
          const button=root?.querySelector<HTMLButtonElement>("[data-model-toggle]");
          if(button?.getAttribute("aria-expanded")!=="true")button?.click();
          root?.querySelector<HTMLElement>("[data-model-close]")?.focus();
        }}>{modelTitle()}</Button>
      </div>}
      {instance.type === "scene3d" && <Suspense fallback={null}>
        <SceneAppearanceSettings key={instance.id} value={instance.settings?.sceneStyle}
          channels={sceneable} active={boundChannels} change={value => set("sceneStyle", value)} />
      </Suspense>}

      {/* 场景通道（3D 多 topic 合成；选项按包里的场景通道动态生成） */}
      {instance.type === "scene3d" && (
        <div className="xv-settings-section">
          <div className="xv-section-title" style={{ display: "flex", alignItems: "center", gap: "var(--xv-space-6)" }}>
            {t("settings.sceneChannels")}
            <Button size="sm" onClick={() => onSceneChannelsChange(instance.id, sceneable.map((c) => c.id))}>
              {t("settings.selectAll")}
            </Button>
            <Button size="sm" onClick={() => onSceneChannelsChange(instance.id, instance.bindId !== null ? [instance.bindId] : [])}>
              {t("settings.clear")}
            </Button>
          </div>
          <LayerTree channels={sceneable} active={boundChannels} change={ids=>onSceneChannelsChange(instance.id,ids)}/>
        </div>
      )}

      {/* schema 字段，按分组渲染 */}
      {[...groups.entries()].map(([group, fields]) => (
        <div key={group} className="xv-settings-section">
          <div className="xv-section-title">{t(group)}</div>
          {fields.map(renderField)}
        </div>
      ))}

    </div>
  );
}

/** 曲线列表编辑器（Plot）：每行 通道 / 数值路径 / 过滤，颜色按顺序自动取序列色。 */
function SeriesEditor({
  instance,
  channels,
  onChange,
}: {
  instance: PanelInstance;
  channels: ChannelLike[];
  onChange: (list: { channelId: number; path: string; filter: string }[]) => void;
}) {
  const series = plotSeriesOf(instance) ?? [];
  const selectable = channels.filter((c) => c.kind !== "video" && c.kind !== "image");
  const update = (i: number, patch: Partial<{ channelId: number; path: string; filter: string }>) =>
    onChange(series.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--xv-space-6)", marginTop: "var(--xv-space-4)" }}>
      {series.map((s, i) => {
        const ch = channels.find((c) => c.id === s.channelId);
        return (
          <div key={i} style={{ display: "flex", flexDirection: "column", gap: "var(--xv-space-4)", padding: "var(--xv-space-6)", border: "1px solid var(--xv-border-subtle)", borderRadius: "var(--xv-radius-md)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--xv-space-6)" }}>
              <span className="xv-swatch" style={{ background: SERIES_VARS[i % SERIES_VARS.length] }} />
              <TopicSelect
                className="xv-select"
                value={s.channelId}
                onChange={(e) => update(i, { channelId: Number(e.target.value) })}
                style={{ flex: 1, minWidth: 0 }}
                aria-label={t("settings.curveChannelLabel", { n: i + 1 })}
              >
                {selectable.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.topic}
                  </option>
                ))}
              </TopicSelect>
              <Button
                variant="ghost"
                size="sm"
                icon="trash"
                aria-label={t("settings.deleteCurveN", { n: i + 1 })}
                title={t("settings.deleteThisCurve")}
                onClick={() => onChange(series.filter((_, j) => j !== i))}
              />
            </div>
            <div style={{ display: "flex", gap: "var(--xv-space-6)", alignItems: "center" }}>
              <input
                className="xv-input"
                value={s.path}
                placeholder={t("settings.curvePath")}
                onChange={(e) => update(i, { path: e.target.value })}
                style={{ flex: 1, minWidth: 0 }}
                aria-label={t("settings.curvePathLabel", { n: i + 1 })}
              />
              <input
                className="xv-input"
                value={s.filter}
                placeholder={t("settings.curveFilter")}
                onChange={(e) => update(i, { filter: e.target.value })}
                style={{ flex: 1, minWidth: 0 }}
                aria-label={t("settings.curveFilterLabel", { n: i + 1 })}
              />
            </div>
            {ch && <span style={{ fontFamily: "var(--xv-font-mono)", fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)" }}>{ch.topic}</span>}
          </div>
        );
      })}
      {selectable.length > 0 && (
        <Button
          size="sm"
          icon="plus"
          onClick={() => onChange([...series, { channelId: selectable[0].id, path: "__size", filter: "" }])}
          title={t("settings.addCurveTitle")}
          style={{ alignSelf: "flex-start" }}
        >
          {t("settings.addCurve")}
        </Button>
      )}
      {series.length === 0 && (
        <span style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)" }}>
          <Icon name="info" size={12} /> {t("settings.noCurveHint")}
        </span>
      )}
    </div>
  );
}
