import {galleryIds} from "./start/gallery";
import guideText from "./start/projectCopy.json";
import exerciseLabels from "./showcase/viewCopy.json";
import {hasAnalysis,analysisView} from "./showcase/analysis";
import {words as sampleWords} from "./showcase/guide";
import {streamLayout} from "./showcase/stream";
import {scenarioAt} from "./showcase/projects";
import { moments as sampleMoments } from "./showcase/guide";
import SampleMoments from "./showcase/Moments";
import type {DerivedView} from "./extensions/derivedSource";
import { PanelBoundary } from "./ui/PanelBoundary";
import { lazyTool } from "./ui/lazyTool";
import { isRobotPanel, robotBindings } from "./robot/robotSignals";
import { useRobotLayout } from "./robot/robotSession";
import type { Sample } from "./start/catalog";
import { demoId, demos, demoSideQuery, instruments, migrateDemoGrid, supportsInstrument } from "./telemetry/projects";
import { hasAppearance } from "./telemetry/appearance";
import { isPro } from "./pro/catalog";
import { availableType, channelsFor, scope } from "./pro/signals";
import { DeviceProvider } from "./pro/context";
import { exampleName, fitDemo, forkExample, initialDemoLayout, preserveDraft, saveCopy, unsavedName } from "./telemetry/layouts";
import { recordLayoutUse } from "./layout/layoutRecent";
import { layoutBindings } from "./layout/layoutFiles";
import { TelemetryProvider } from "./telemetry/Selection";
import { humanMoments, DemoDock, DemoMoments, SavePrompt } from "./telemetry/DemoDock";

import { tfChannelIds as projectionTfIds } from "./panels/registry";
import { openReviewWindow } from "./tauri-bridge";
import {createEventStore,EventContext} from "./EventTrack";
import {canCapturePanel, useTabCapture} from "./tabCapture";
import {calibrationChannel,cameraLayers,uniqueTopic,cameraCatalog,readWall,sourceOf,visibleWall} from "./panels/wallPlan";
import {reviewLayout} from "./panels/reviewLayout";
import type {Version} from "./versions";
import {lazy, Suspense} from "react";
import type {ReviewProps} from "./review";
import renderWords from "./monitor/renderWords.json";
import "./review.css";
const ConfigWindow = lazyTool("ConfigWindow", async () => (await import("./ConfigWindow")).ConfigWindow);
const TrackLinkControls = lazyTool("TrackLinkControls", async () => (await import("./TrackLinkControls")).TrackLinkControls);
const CommandPalette = lazyTool("CommandPalette", async () => (await import("./CommandPalette")).CommandPalette);
const SelectionDetails = lazyTool("SelectionDetails", async () => (await import("./SelectionDetails")).SelectionDetails);
const TopicGraphPanel = lazyTool("TopicGraphPanel", async () => (await import("./TopicGraphPanel")).TopicGraphPanel);
const VariablesPanel = lazyTool("VariablesPanel", async () => (await import("./VariablesPanel")).VariablesPanel);
const DataSourcePanel = lazyTool("DataSourcePanel", async () => (await import("./DataSourcePanel")).DataSourcePanel);
const ShortcutsWindow = lazyTool("ShortcutsWindow", async () => (await import("./ShortcutsWindow")).ShortcutsWindow);
const TFWindow = lazyTool("TFWindow", async () => (await import("./TFWindow")).TFWindow);
const SettingsDrawer = lazyTool("SettingsDrawer", async () => (await import("./SettingsDrawer")).SettingsDrawer);
const ProjectGuide = lazy(()=>import("./start/Guide"));
const RenderMonitor = lazy(() => import("./monitor/RenderMonitor"));
const TelemetryPanel = lazy(() => import("./telemetry/TelemetryPanel"));
import {isDriving} from "./driving/catalog";
const DrivingPanel = lazy(() => import("./driving/Panel"));
const DevicePanel = lazy(() => import("./pro/Panel"));
const DeviceEvents = lazy(() => import("./pro/EventStrip"));
const Recommend = lazy(() => import("./pro/RecommendationPanel"));
const RobotPanel = lazy(() => import("./robot/RobotPanels").then(m => ({ default: m.RobotPanel })));
const ExtManagerView = lazy(()=>import("./extensions/ExtManagerView").then(m=>({default:m.ExtManagerView})));
const MapPanel = lazy(()=>import("./map/MapPanel"));
const TrajectoryPanel = lazyTool("TrajectoryPanel", async () => (await import("./TrajectoryPanel")).TrajectoryPanel);
const BatchConvertPanel = lazyTool("BatchConvertPanel", async () => (await import("./BatchConvertPanel")).BatchConvertPanel);
type LivePanelProps = NonNullable<Parameters<typeof import("./LivePanel").LivePanel>[0]>;
const LivePanel = lazyTool<LivePanelProps>("LivePanel", async () => (await import("./LivePanel")).LivePanel);
const ComparePanel = lazyTool("ComparePanel", async () => (await import("./ComparePanel")).ComparePanel);
const ReviewPanel = lazy(()=>import("./ReviewPanel"));
import { AudioPanel } from "./AudioPanel";
import { TopicGraph } from "./ros/topicGraph";
import { sameTarget, type TargetTrack } from "./scene/trackLinks";
import type { ObjectRef } from "./scene/parse";
import { playbackGate } from "./playbackGate";
import { sessionFor, visibleLeaves } from "./replaySession";
/**
 * The outer dock owns utility windows and workspace tabs. Each visible
 * workspace renders its own panel tree against the same playback clock.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useContext } from "react";
import { DockContext, DockWindowContext, DockWindow } from "./dock/DockLayout";
import { insertBesideId, insertNodeAtIntent, idsOf, placeNewPanel } from "./dock/tree";
import { classifyChange, emptyHistory, pushHistory, redo as redoHistory, undo as undoHistory, type HistoryState, type PanelEdit } from "./dock/history";
import { isTypingTarget, matchesWorkspaceKey, workspaceKeyLabel } from "./shortcuts";
import type { TimeRange } from "./timeline/math";
import type { DropIntent, MosaicNode, MosaicPath } from "./dock/types";
import { createPortal } from "react-dom";
import { PanelControlsProvider } from "./panels/controls";
import { deskTree, fitDesk, restoreBindings, workbenchLayout, type DeskMode } from "./panels/workbench";
import type { XvpPackage } from "./wasm";
import type { FrameSource } from "./frame-source";
import { ensurePacksForChannels } from "./loader";
import { Button } from "./ui/Button";
import { Icon } from "./ui/Icon";
import { VideoPanel } from "./VideoPanel";
import { RawPanel } from "./RawPanel";
import { PlotPanel } from "./PlotPanel";
import { Scene3DPanel } from "./Scene3DPanel";
import { ImagePanel } from "./ImagePanel";
import { LogPanel } from "./LogPanel";
import { TablePanel } from "./TablePanel";
import { GaugePanel } from "./GaugePanel";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { StatesPanel } from "./StatesPanel";
import { QueryPanel } from "./QueryPanel";
import { MarkdownPanel } from "./MarkdownPanel";
import { useVariables } from "./variables";
import { useAnnotations } from "./annotations";
const AnnotationsPanel = lazyTool("AnnotationsPanel", async () => (await import("./AnnotationsPanel")).AnnotationsPanel);
import type { Command } from "./CommandPalette";

import {PluginSurface} from "./extensions/PluginSurface";
import {usePluginShell,pluginIcon} from "./extensions/ShellExtensions";
import {windowId} from "./extensions/contributions";
import {hasExtensionUpdates,findExtPanel,contributions} from "./extensions/manager";
import { SandboxPanel } from "./extensions/SandboxPanel";
import {
  DEFAULT_REGISTRY_URL,
  dependenciesOfLayout,
  extVersion,
  providerVersion,
  fetchRegistry,
  installDependency,
  missingExtDependencies,
  subscribeExt,
} from "./extensions/manager";
import type { ExtDependency } from "./extensions/manifest";
import type { RegistryEntry } from "./extensions/manager";
import type { LivePanelStatus } from "./LivePanel";
import { Timeline } from "./Timeline";
import { PanelMosaic, MaximizePanelButton } from "./PanelMosaic";
import { TopicsPanel } from "./TopicsPanel";
import { getLocale, localWords, t } from "./i18n";
import { PanelDock } from "./layout/PanelDock";
import { PanelGuide } from "./layout/PanelGuide";
import { buildPanelLibrary } from "./layout/panelLibrary";
import { createPanel } from "./layout/createPanel";
import type { TutorialRequest } from "./layout/tutorialLinks";
import { toast } from "./ui/Toast";
import { categories, robotSections } from "./layout/panelCatalog";
import { isWorkspaceId, type DockChangeMeta } from "./dock/types";
import { getNodeAtPath, mergeWithLeaf } from "./dock/tree";
import { activeId, activateWorkspace, newWorkspace, closeWorkspace, workspaceTree, workspaceIds, reconcileOuter,
  removeWindow, revealUtility, separateWorkspaceTabs, upgradeStartDock, singleWorkspace, updateWorkspace } from "./dock/workspaces";
import { ShellMenus, ShellSearch, WindowRail, windowIcons, CloseWorkspace, type Menu, type Action } from "./dock/Shell";
import {
  defaultLayout,
  defaultOuter,
  rosSnapshotLayout,
  loadLayoutV2,
  saveLayoutV2,
  ensureSingleton, removeSingleton,
  focusSingleton,
  collectIds,
  layoutFromUrlParam,
  layoutToShareParam,
  shareUrlFor,
  layoutParamRequestsDefault,
  layoutFromPackage,
  nextPanelId,
  panelTitle,
  visibilityOf,
  sceneChannelsOf,
  SINGLETON_WORKSPACE, SINGLETON_PANELS,
  SINGLETON_SETTINGS,
  SINGLETON_LAYOUTS,
  SINGLETON_CONFIG,
  SINGLETON_VARIABLES,
  SINGLETON_ANNOTATIONS,
  SINGLETON_TF,
  SINGLETON_BATCH,
  SINGLETON_DATASOURCE,
  SINGLETON_COMPARE,
  SINGLETON_LIVE,
  SINGLETON_TIMELINE,
  SINGLETON_TOPICS,
  SINGLETON_SHORTCUTS,
  SINGLETON_EXTENSIONS,
  VIEW_SINGLETONS,PANEL_LABEL,
  recommendedPanel,
  panelAcceptsChannel,
  type ChannelLike,
  type PanelInstance,
  type PanelType,
  type Visibility3D,
  type WorkspaceLayoutV2,
} from "./panels/registry";

/** 面板库（U2）：类型 → 图标。图标只表意，按钮带 aria-label（中文名在 PANEL_LABEL） */
import { isImageChannel, PANEL_LIBRARY } from "./panels/registry";

/**
 * 窗口右上控件：最大化 / 关闭（替换 react-mosaic 的 Blueprint 默认按钮——
 * 那套依赖 Blueprint CSS，未加载时渲染成空白宽按钮，tooltip 也是英文）。
 */
function WindowControls({keep=false}:{keep?:boolean}) {
  const { path } = useContext(DockWindowContext);
  const { mosaicActions } = useContext(DockContext);
  return (
    <div className="xv-win-controls">
      <MaximizePanelButton path={path} />
      <Button variant="ghost" size="sm" icon="close" disabled={keep} title={t(keep?"shell.keep":"win.close")} aria-label={t("win.closeAria")} onClick={() => mosaicActions.remove(path)}>
        {t("win.closeShort")}
      </Button>
    </div>
  );
}

/**
 * 合并 tab 后的标签组控件：替换 mosaic 默认的"拆分/关闭"空白图标按钮。
 * 拆出 = 纯树操作（把活动 tab 从 tabs 节点摘出，与剩余组横向并列），
 * 不依赖库的 createNode；拆出后该窗口标题即可自由拖动/分割/合并。
 */
function TabGroupControls({ path, onDetach }: { path: MosaicPath; onDetach: (p: MosaicPath) => void }) {
  const { mosaicActions } = useContext(DockContext);
  return (
    <div className="xv-win-controls">
      <MaximizePanelButton path={path} />
      <Button
        variant="ghost"
        size="sm"
        icon="detach"
        title={t("win.detach")}
        aria-label={t("win.detachAria")}
        onClick={() => onDetach(path)}
      >
        {t("win.detachShort")}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        icon="close"
        title={t("win.closeGroupTitle")}
        aria-label={t("win.closeGroupAria")}
        onClick={() => mosaicActions.remove(path)}
      >
        {t("win.closeGroupShort")}
      </Button>
    </div>
  );
}

export interface VideoEntry {
  trackId: number;
  frameIndex: number;
  label: string;
}

export interface WorkspaceProps {
  onShowLaunch: () => void;
  onPickFile: () => void;
  onConnectSource: () => void;
  onShowGuide: () => void;
  projectName?: string;
  projectLocation?: string;
  desktop: boolean;
  openReviewClock?: () => string | undefined;
  toggleReviewFollow?: () => void;
  reviewFollow?: boolean;
  sample?: Sample;
  sampleStart?: "sample" | "recent";
  tutorial?: TutorialRequest;
  previewLayout?: { current: {key:string; json:string} | null };

  pkgKey: string;
  pkg: XvpPackage;
  channels: ChannelLike[];
  timeNs: number;
  t0: number;
  t1: number;
  frameSource: FrameSource | null;
  videoEntries: VideoEntry[];
  /** 标注面板跳转用 */
  onSeek?: (timeNs: number) => void;
  /** pack 按需加载完成（App 据此重新 seek 视频帧） */
  onPacksReady?: () => void;
  /** 已加载包元数据（数据源信息面板用） */
  loaded?: import("./loader").LoadedPackage;
  /** D1：统一数据源（回放实现；面板逐步从 pkg 直调迁移到它） */
  dataSource?: import("./datasource").DataSource;
  /** H7：界面语言（切语言时强制重渲染窗格标题/菜单文案） */
  lang?: string;
  /** 对比包（C14 多包对比） */
  compare?: ({pkg: XvpPackage} & Pick<Version, "channels" | "label"> & Partial<Pick<Version, "id" | "offsetMs" | "partial">>) | null;
  versions?:Version[];
  offsetVersion?:(id:number,offset:number)=>void;
  /** 顶栏数据源发起的实时连接请求（rosbridge / Foxglove / XVP 流 / disconnect） */
  liveConnectReq?: { url: string; protocol: string; seq: number } | null;
  /** K3：实时消息进工作台数据源（实时面板创建 LiveDataSource，App 消费） */
  liveSink?: {
    onConnected(source: import("./liveDataSource").LiveDataSource): void;
    onDisconnected(): void;
    ingest(topic: string, type: string, encoding: string, schemaName: string, schema: string | undefined, msg: unknown, sourceNs?: number): void;
  };
  /** 实时连接状态上报（顶栏徽章） */
  onLiveStatus?: (s: LivePanelStatus) => void;
  /** XVP/1 流（X4.2）：索引/块更新时把累计的 wasm 包交给上层换数据源 */
  onXvpPackage?: (pkg: unknown, url: string) => void;
  // ---- 时间轴窗格（与工作区同等可拖拽的面板） ----
  keyframeTimes?: number[];
  /** E6：各视频轨的已缓冲时间段（稀疏模式 1Hz 采样） */
  bufferedTracks?: { startNs: number; endNs: number }[][];
  playing?: boolean;
  onTogglePlay?: () => void;
  onReplay?: () => void;
  loop?: boolean;
  onToggleLoop?: () => void;
  speed?: number;
  onSpeedChange?: (v: number) => void;
  /** 循环区间（时间轴上框选的 A/B）；null = 整段 */
  loopRegion?: TimeRange | null;
  initialClip?: TimeRange;
  onLoopRegionChange?: (region: TimeRange | null) => void;
  /** 步进一格的长度（纳秒）与步进回调 */
  stepNs?: number;
  onStep?: (dir: 1 | -1, count?: number) => void;
}

const EMPTY_PANEL_SETTINGS: Record<string, unknown> = Object.freeze({});

function deskKey(key: string, mode?: DeskMode) {
  return mode ? "xv-desk:"+mode+":"+key : key;
}

export function Workspace({
  onShowLaunch, onPickFile, onConnectSource, onShowGuide, projectName, projectLocation, desktop, sample, sampleStart, tutorial, previewLayout,
  openReviewClock, toggleReviewFollow, reviewFollow,
  pkgKey, pkg, channels:sourceChannels, timeNs, t0, t1, frameSource, videoEntries, onSeek, onPacksReady,
  loaded, compare, versions=[], offsetVersion, liveConnectReq, onLiveStatus, liveSink,
  keyframeTimes = [], playing = false, onTogglePlay, onReplay, loop = false, onToggleLoop, speed = 1, onSpeedChange,
  loopRegion = null, initialClip, onLoopRegionChange, onStep, bufferedTracks, dataSource:baseSource, lang = "zh", onXvpPackage,
}: WorkspaceProps) {
  const extRevision = useSyncExternalStore(subscribeExt, extVersion, extVersion);
  const liveSource=baseSource?.kind==="live"?baseSource:undefined;
  const providerRevision=providerVersion();
  const derivedScope=useMemo(()=>({}),[pkgKey,pkg,providerRevision,liveSource]);
  const [derived,setGenerated]=useState<{derivedScope:object; views:DerivedView[]}>();
  const generated=useMemo(()=>derivedScope===derived?.derivedScope?derived.views:[],[derivedScope,derived]);
  const dataSource=useMemo(()=>generated.reduce((ds,view)=>ds&&view.attach(ds),baseSource),[generated,baseSource]);
  const subscriptions=useRef(new Map<DerivedView,()=>void>());
  const [liveEpoch,refreshDerived]=useState(0);
  const channels=useMemo(()=>generated.length?[...sourceChannels,...generated.map(v=>({...v.channel}))]:sourceChannels,
    [sourceChannels,generated,liveEpoch]);
  useEffect(()=>{
    const active=subscriptions.current;
    for (const [view,stop] of active) if (!generated.includes(view)) {
      stop();
      active.delete(view);
    }
    if (liveSource) for (const view of generated) {
      if (view.live && !active.has(view)) active.set(view,view.live.start(liveSource,()=>refreshDerived(n=>n+1)));
    }
  },[generated,liveSource]);
  useEffect(()=>()=>{
    for (const stop of subscriptions.current.values()) stop();
    subscriptions.current.clear();
  },[]);
  const stopDerived=useCallback((view:DerivedView)=>{
    setGenerated(old=>old && {...old,views:old.views.filter(v=>v!==view)});
  },[]);
  useEffect(()=>{setGenerated(old=>old?.derivedScope===derivedScope?old:undefined);},[derivedScope]);
  const onDerived=useCallback((view:DerivedView)=>setGenerated(old=>{
    const list=old?.derivedScope===derivedScope?old.views:[];
    return list.some(v=>v.channel.id===view.channel.id||v.channel.topic===view.channel.topic)
      ?old:{derivedScope,views:[...list,view]};
  }),[derivedScope]);
  const project = dataSource?.kind === "ext" && dataSource.baseUrl === pkgKey ? demoId(pkgKey) : undefined;
  /** W3：布局状态带撤销 / 重做。所有写入口都走 setLayout——它先按变化的种类决定这次进不进历史 */
  // Mosaic may remount a tile during rearrangement. Keep the WebSocket session
  // in a stable portal until the user actually closes the live window.
  const [liveHost]=useState(()=>{
    const el=document.createElement("div");
    el.className="xv-live-host";
    return el;
  });
  const attachLive=useCallback((node:HTMLDivElement|null)=>{if(node)node.append(liveHost);},[liveHost]);
  const [graph] = useState(() => new TopicGraph());
  const recordingKey = dataSource?.recordingIdentity ?? pkg;
  const eventStore=useMemo(()=>createEventStore(),[pkgKey,recordingKey]);
  const [detachedView] = useState(() => new URLSearchParams(location.search).get("view") === "detached");
  const [linkedObject, onLinkObject] = useState<ObjectRef | null>(null);
  const [targetReports,setTargetReports]=useState<TargetTrack[]>([]);
  const trackSource=dataSource?.recordingIdentity ?? dataSource?.info;
  const reports=useMemo(()=>targetReports.filter(report=>report.source===trackSource),[targetReports,trackSource]);
  const activeTarget=reports.find(report=>sameTarget(report.object,linkedObject));
  useEffect(() => { onLinkObject(null);setTargetReports([]); }, [recordingKey]);
  const acceptTarget=useCallback((report:TargetTrack)=>{
    setTargetReports(current=>[report,...current.filter(old=>old.source===report.source&&!sameTarget(old.object,report.object))].slice(0,4));
  },[]);
  useEffect(()=>{
    if(!linkedObject || activeTarget || !dataSource || sample?.id!=="tracking") return;
    const task=new AbortController();
    void import("./telemetry/reviewBindings").then(async ({reviewRole,trackGeo,trackField})=>{
      if(task.signal.aborted || reviewRole(dataSource)!=="tracking") return;
      const {scanTargetLinks}=await import("./scene/trackLinkScan");
      if(task.signal.aborted) return;
      const report=await scanTargetLinks(dataSource,channels,linkedObject,trackGeo,trackField,5e9,task.signal);
      if(!task.signal.aborted) acceptTarget(report);
    }).catch(()=>{if(!task.signal.aborted) toast(t("app.toolFailed"),"danger");});
    return ()=>task.abort();
  },[sample?.id,dataSource,channels,linkedObject,activeTarget,acceptTarget]);
  const [pendingLayout,setPendingLayout]=useState<{layout:WorkspaceLayoutV2;id:string}>();
  const [layout, setLayoutState] = useState<WorkspaceLayoutV2 | null>(null);
  const layoutRef = useRef<WorkspaceLayoutV2 | null>(null);
  // Opening an example is a preview until a layout is edited or selected.
  // Keep the previous autosave available to Recent, including unsaved edits.
  const previousDraft = useRef<WorkspaceLayoutV2 | null>(null);
  const tutorialPreview = useRef(false);
  const tutorialFocus = useRef<string | undefined>(undefined);
  const historyRef = useRef<HistoryState<PanelInstance>>(emptyHistory<PanelInstance>());
  const setLayout = useCallback((next: WorkspaceLayoutV2 | null | ((cur: WorkspaceLayoutV2 | null) => WorkspaceLayoutV2 | null), edit?: PanelEdit | "replace") => {
    const cur = layoutRef.current;
    let value = typeof next === "function" ? next(cur) : next;
    if (value === cur || !value) return;
    if (cur && edit !== "replace" && (value.inner !== cur.inner || value.extraWorkspaces !== cur.extraWorkspaces || value.outerTree !== cur.outerTree)) {
      value = forkExample(layoutOwner.current, cur, value);
    }
    if (cur && !cur.desk && (edit === "replace" ||
        value.inner !== cur.inner || value.extraWorkspaces !== cur.extraWorkspaces)) {
      tutorialPreview.current = false;
      if (previousDraft.current && preserveDraft(layoutOwner.current, previousDraft.current, cur)) previousDraft.current = null;
    }
    historyRef.current = pushHistory(historyRef.current, cur, edit ?? classifyChange(cur, value), performance.now());
    layoutRef.current = value;
    setLayoutState(value);
  }, []);
  const [closing,setClosing]=useState<string>();
  const layouts = useRef<Partial<Record<DeskMode | "original", WorkspaceLayoutV2>>>({});
  const layoutOwner = useRef("");
  const beforeSettings = useRef<WorkspaceLayoutV2["outerTree"] | null>(null);
  const dismissSettings = useCallback((cur: WorkspaceLayoutV2, tree = removeSingleton(cur.outerTree, SINGLETON_SETTINGS)) => {
    if (!tree) return cur;
    if (!cur.desk) return {...cur,outerTree:tree};
    const ids = collectIds(tree);
    // A dock opened or closed while the drawer was up must keep its new state.
    const before = beforeSettings.current;
    if (before && [...ids].every(k => [SINGLETON_WORKSPACE, SINGLETON_TIMELINE, SINGLETON_LIVE].includes(k))
        && ids.has(SINGLETON_TIMELINE) && ids.has(SINGLETON_WORKSPACE)
        && ids.has(SINGLETON_LIVE) === collectIds(before).has(SINGLETON_LIVE)) {
      return {...cur, outerTree: before};
    }
    return {...cur, outerTree: tree};
  }, []);
  function resolveDesk(current: WorkspaceLayoutV2, mode: DeskMode | "original") {
    const active = current.desk ?? "original";
    layouts.current[active] = current.desk && collectIds(current.outerTree).has(SINGLETON_SETTINGS)
      ? dismissSettings(current) : current;
    const cached = layouts.current[mode] ?? loadLayoutV2(deskKey(pkgKey, mode === "original" ? undefined : mode));
    const valid = cached && [...collectIds(cached.inner.tree)].every(id => cached.inner.windows[id])
      && collectIds(cached.outerTree).has(SINGLETON_WORKSPACE);
    const wanted = valid ? restoreBindings(cached,channels) : mode === "original" ? null
      : workbenchLayout(mode, {...singleWorkspace(current),layoutEntry:undefined}, channels, videoTrackIds, window.innerWidth);
    if (!wanted) return current;
    const live = collectIds(current.outerTree).has(SINGLETON_LIVE);
    const outerTree = live ? ensureSingleton(wanted.outerTree, SINGLETON_LIVE)
      : removeSingleton(wanted.outerTree, SINGLETON_LIVE) ?? SINGLETON_WORKSPACE;
    return fitDesk({...wanted, desk: mode === "original" ? undefined : mode, outerTree, timeline: current.timeline}, window.innerWidth);
  }
  const switchDesk = (mode: DeskMode | "original") => {
    const current = layoutRef.current;
    if (!current || layoutOwner.current !== pkgKey || (current.desk ?? "original") === mode) return;
    const wanted=resolveDesk(current, mode);
    if(wanted===current)return;
    // Desk presets have independent history and autosave keys.
    historyRef.current=emptyHistory<PanelInstance>();
    layoutRef.current=wanted;
    setLayoutState(wanted);
    beforeSettings.current = null;
    setSettingsFor(null);
    showDetails(false);

  };
  useEffect(() => {
    const narrow = window.matchMedia("(max-width:699px)");
    const landscape = window.matchMedia(demoSideQuery);
    const reflow = () => {
      const cur = layoutRef.current;
      if (!cur) return;
      if (Object.keys(cur.extraWorkspaces ?? {}).length) return;
      const next = cur.desk ? fitDesk(cur, window.innerWidth) : project ? fitDemo(project, channels, cur) : cur;
      if (next === cur) return;
      layoutRef.current = next;
      setLayoutState(next);
    };
    narrow.addEventListener("change", reflow);
    if (project) landscape.addEventListener("change", reflow);
    return () => {
      narrow.removeEventListener("change", reflow);
      landscape.removeEventListener("change", reflow);
    };
  }, [project, channels]);
  const [outerRevealKey, setOuterRevealKey] = useState(0);
  const focusLayoutSearch = useRef(false);
  useEffect(() => {
    if (!focusLayoutSearch.current) return;
    focusLayoutSearch.current = false;
    const field = document.querySelector<HTMLInputElement>("[data-layout-search]");
    if (!field) return;
    // A maximized sibling can keep the dock hidden until Mosaic restores its geometry.
    const observer = new ResizeObserver(([entry]) => {
      if (!entry.contentRect.width) return;
      observer.disconnect();
      field.focus();
      field.select();
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [outerRevealKey, pkgKey]);
  const [guideSource,showProjectGuide]=useState<string>();
  const [details,showDetails]=useState(false);
  const [monitorOpen,setMonitorOpen]=useState(false);
  const closeMonitor=useCallback(()=>setMonitorOpen(false),[]);
  const monitorTitle=localWords(renderWords[lang==="zh"?"zh":"en"]).title;
  const detailButton=useRef<HTMLButtonElement>(null);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);

  const seededFor = useRef<string>("");
  // Frame indices change during playback. Layout matching only depends on the list of tracks.
  const tracks = videoEntries.length ? loaded?.info.videoTracks ?? videoEntries : undefined;
  const videoTrackIds = useMemo(() => tracks?.map(v => "trackId" in v ? v.trackId : v.id) ?? [], [tracks]);
  const { vars, update: updateVars } = useVariables(pkgKey);
  // X5.3：变量清单镜像到 window（App 的 postMessage v2 getVariables 读这里）
  useEffect(() => {
    (window as unknown as { __xvVars?: unknown }).__xvVars = vars;
  }, [vars]);

  const panelLibrary = useMemo(() => buildPanelLibrary(project, channels),
    [project, channels, lang, extRevision]);

  // X1.8：布局声明依赖的扩展没装（或被停用、版本不符）→ 顶部横幅列出，可一键从注册表装
  const layoutDeps = layout?.extensions;
  const depSig = useMemo(() => {
    const declared = layoutDeps ?? [];
    const used = dependenciesOfLayout({ inner: layout?.inner });
    const windows=layout?[...collectIds(layout.outerTree)].filter(id=>windowId.test(id)).map(id=>({name:id.slice(4).split("/")[0]})):[];
    return JSON.stringify([...new Map([...windows,...used,...declared].map(d=>[d.name,d])).values()]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depSigKeys(layoutDeps),layout?.outerTree,layout?.inner?.windows]);
  const [extDeps, setExtDeps] = useState<{ dep: ExtDependency; title?: string; permissions: string[] }[]>([]);
  const [depsBusy, setDepsBusy] = useState(false);
  useEffect(() => {
    const deps = depSig === "[]" ? [] : (JSON.parse(depSig) as ExtDependency[]);
    const missing = missingExtDependencies(deps);
    if (missing.length === 0) {
      setExtDeps((cur) => (cur.length ? [] : cur));
      return;
    }
    let cancelled = false;
    void (async () => {
      let entries: RegistryEntry[] = [];
      try {
        entries = (await fetchRegistry(DEFAULT_REGISTRY_URL)).extensions;
      } catch {
        /* 离线：只报名字 */
      }
      if (cancelled) return;
      setExtDeps(
        missing.map((d) => {
          const e = entries.find((x) => x.name === d.name);
          return { dep: d, title: e?.title, permissions: e?.permissions ?? [] };
        }),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [depSig, extRevision]);
  const installDeps = useCallback(async () => {
    setDepsBusy(true);
    try {
      for (const { dep } of extDeps) await installDependency(dep, DEFAULT_REGISTRY_URL);
    } catch (e) {
      const { toast } = await import("./ui/Toast");
      toast(t("ext.deps.failed", { message: String((e as Error)?.message ?? e).slice(0, 140) }), "danger");
    } finally {
      setDepsBusy(false);
    }
  }, [extDeps]);
  const { annotations, status: saveStatus, update: updateAnnotations, add: addAnnotation } = useAnnotations(pkgKey);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const loadedPacksRef = useRef<{ pkg: typeof pkg; key: string } | null>(null);
  const [packLoading, setPackLoading] = useState(false);

  const visible = useMemo(()=>layout ? visibleLeaves(layout.outerTree).filter(isWorkspaceId)
    .flatMap(id=>visibleLeaves(workspaceTree(layout,id))) : [], [layout?.inner.tree,layout?.extraWorkspaces,layout?.activeWorkspace,layout?.outerTree]);
  // Frame indexes change on every tick. Only refresh the camera catalog on metadata changes.
  const trackSignature = videoTrackIds.join(",");
  const wallCatalog = useMemo(() => cameraCatalog(
    trackSignature ? trackSignature.split(",").map(Number) : [], channels, isImageChannel
  ), [trackSignature,channels]);
  const startupTracks = visible.flatMap(id => {
    const w = layout?.inner.windows[id];
    if (w?.type === "wall") {
      const {list} = visibleWall(readWall(w, wallCatalog));
      const active = new Set(list.map(row => sourceOf(row,wallCatalog)?.track));
      return videoEntries.filter(e => e.frameIndex >= 0 && active.has(e.trackId)).map(e => e.trackId);
    }
    return w?.type === "video" && w.bindId != null &&
      videoEntries.some(v => v.trackId === w.bindId && v.frameIndex >= 0) ? [w.bindId] : [];
  }).join(",");
  const [historySource, setHistorySource] = useState<FrameSource | null>(null);
  const deferHistory = !!startupTracks && !!frameSource && historySource !== frameSource;
  useEffect(() => {
    if (!frameSource || !deferHistory) return;
    // Preload scene data now, but avoid compiling shaders and fetching all
    // plot history in the same frame as the first camera interaction.
    const deadline = performance.now() + 1500;
    let timer: number | undefined;
    const cancel = sessionFor(frameSource).afterFirstFrames(startupTracks.split(",").map(Number), () => {
      const stop = Math.min(deadline, performance.now() + 400);
      const resume = () => {
        if (!playbackGate.hasPendingFrames() || performance.now() >= stop) {
          setHistorySource(frameSource);
        } else {
          timer = window.setTimeout(resume, 16);
        }
      };
      timer = window.setTimeout(resume, Math.min(120, Math.max(0, stop - performance.now())));
    });
    return () => {
      cancel();
      window.clearTimeout(timer);
    };
  }, [frameSource, startupTracks, deferHistory]);

  // 按需加载（C13）：只下载当前布局绑定面板所在轨道的 pack（关闭的面板不下载）
  useEffect(() => {
    if (!layout || dataSource?.kind==="live") return;
    // Indexed MCAP packages already contain the complete, bounded window.
    // Avoid flashing a loading status or remounting panels on every handoff.
    if (pkgKey.startsWith("mem:conv/window-") && dataSource?.packPaths.every(path => pkg.has_pack(path))) {
      loadedPacksRef.current = null;
      setPackLoading(false);
      return;
    }
    const trackIds = new Set<number>();
    const boundChIds: number[] = [];
    for (const id of visible) {
      const w = layout.inner.windows[id];
      if (!w || (deferHistory && w.type === "plot")) continue;
      if(availableType(w.type) && (w.settings?.reviewSource || w.type==="proC1"))continue;
      if (w.type === "video") {
        if (w.bindId !== null) trackIds.add(w.bindId);
      } else if (w.bindId !== null) {
        boundChIds.push(w.bindId);
      }
      if (isRobotPanel(w.type)) boundChIds.push(...robotBindings(w, channels));
      if(availableType(w.type)&&!supportsInstrument(project,w.type))
        boundChIds.push(...channelsFor(w,channels).map(c=>c.id));
      if(w.type==="inspect"&&typeof w.settings?.channel==="number")boundChIds.push(w.settings.channel);
      if(w.type==="diagnostics")boundChIds.push(...channels.filter(c=>/DiagnosticArray/.test(c.schemaName??"")||/diagnostics/.test(c.topic)).map(c=>c.id));
      if (w.type==="image" || w.type==="video") {
        for (const key of ["overlay2D","overlayScene","calibChannel"]) {
          const value=w.settings?.[key];
          if (typeof value==="number") boundChIds.push(value);
        }
        const autoScene=w.type==="image" && Object.values(layout.inner.windows).find(win=>win.type==="scene3d")?.bindId;
        if (typeof w.settings?.overlayScene==="number" || typeof autoScene==="number" && channels.some(calibrationChannel)) {
          if (typeof w.settings?.overlayScene!=="number" && typeof autoScene==="number") boundChIds.push(autoScene);
          if (typeof w.settings?.calibChannel!=="number") boundChIds.push(...channels.filter(calibrationChannel).map(c=>c.id));
          boundChIds.push(...projectionTfIds(channels));
        }
      }
      if (w.type==="wall") {
        const plan=readWall(w,wallCatalog);
        for (const row of visibleWall(plan).list) {
          const layers=cameraLayers(plan,row);
          if (!layers.enabled || (!layers.scene && !layers.lanes)) continue;
          for (const name of [layers.scene,layers.lanes,layers.calibration]) {
            const ch=uniqueTopic(channels,name);
            if (ch) boundChIds.push(ch.id);
          }
          if (!layers.calibration) boundChIds.push(...channels.filter(calibrationChannel).map(c=>c.id));
          boundChIds.push(...projectionTfIds(channels));
        }
      }
      const sc = w.settings?.sceneChannels as number[] | undefined;
      if (sc) boundChIds.push(...sc);
    }
    // 视频面板绑定的是轨：找到该轨的通道。
    // D2：video 轨的 pack 由帧 worker 独占装载（sparse 或稠密都在 worker），主线程排除避免重复传输。
    // 这条契约对通道清单（bindId / sceneChannels 混进了相机通道）同样成立：按通道的轨类型过滤，
    // 否则主线程会把视频轨整包再拉一遍——去重只在单个包实例内成立，跨线程就是重复下载。
    const trackKinds = new Map(
      (JSON.parse(pkg.tracks_json()) as { id: number; kind: string }[]).map((t) => [t.id, t.kind]),
    );
    const chTrack = new Map(
      (JSON.parse(pkg.channels_json()) as { id: number; trackId: number }[]).map((c) => [c.id, c.trackId]),
    );
    const chIds = boundChIds.filter((id) => {
      const t = chTrack.get(id);
      return t === undefined || trackKinds.get(t) !== "video";
    });
    for (const t of trackIds) {
      if (trackKinds.get(t) === "video") continue;
      const ch = channels.find((c) => (c as { trackId?: number }).trackId === t);
      if (ch) chIds.push(ch.id);
    }
    const key = pkgKey + ":" + [...new Set(chIds)].sort((a, b) => a - b).join(",");
    if (loadedPacksRef.current?.pkg === pkg && loadedPacksRef.current.key === key) return;
    const request = { pkg, key };
    loadedPacksRef.current = request;
    setPackLoading(true);
    ensurePacksForChannels(pkg, dataSource?.baseUrl ?? pkgKey, [...new Set(chIds)], { timeNs })
      .then((r) => {
        if (loadedPacksRef.current === request && r.loadedPacks.length > 0) {
          // 包对象原地更新。通过版本号通知读取面板，保留话题输入、焦点和滚动位置。
          setPackEpoch((e) => e + 1);
          onPacksReady?.();
        }
      })
      .finally(() => { if (loadedPacksRef.current === request) setPackLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, channels, pkg, pkgKey, dataSource?.baseUrl, visible, deferHistory, wallCatalog, project]);

  const [packEpoch, setPackEpoch] = useState(0);

  // 顶栏"连接"后自动打开实时连接单例（订阅/发布管理在那里）
  useEffect(() => {
    const open = () => openSingleton(SINGLETON_LIVE);
    window.addEventListener("xv-open-live", open);
    return () => window.removeEventListener("xv-open-live", open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 包切换：恢复持久化布局（v2 / v1 迁移），失败播种默认
  useEffect(() => {
    if (seededFor.current === pkgKey) return;
    seededFor.current = pkgKey;
    setClosing(undefined);
    setPendingLayout(undefined);
    layouts.current = {};
    beforeSettings.current = null;
    setSettingsFor(null);
    layoutOwner.current = "";
    historyRef.current = emptyHistory<PanelInstance>(); // 换包：历史清空（不能撤回到上一个包的布局）
    previousDraft.current = null;
    tutorialPreview.current = !!tutorial;
    tutorialFocus.current = undefined;
    // A gallery selection supersedes the previous URL's layout/desk. Recent
    // restores the autosave. Direct links still honor explicit URL overrides.
    let cancelled = false;
    (async () => {
      const guide = tutorial ? await import("./layout/tutorialLayout").catch(() => null) : null;
      if (cancelled) return;
      // 种下布局的同时把这个包保存的循环区间交给上层（播放循环在 App 里）；没有保存过就清掉
      const seed = (l: WorkspaceLayoutV2) => {
        if (tutorial) {
          const preview = guide?.tutorialLayout(tutorial, l, project, channels, videoTrackIds, panelLibrary);
          if (!preview || preview.unavailable) toast(t("tutorial.unavailable"));
          if (preview) l = preview.layout;
          if (preview?.selected) setSettingsFor(preview.selected);
          if (preview && !preview.unavailable) tutorialFocus.current = preview.selected ?? tutorial.panel ?? undefined;
        }
        layoutOwner.current = pkgKey;
        // A named or shared layout is the starting point, even when made from a preset.
        const separated=separateWorkspaceTabs(l.outerTree);
        const outerTree=collectIds(separated).has(SINGLETON_WORKSPACE)?separated:ensureSingleton(separated,SINGLETON_WORKSPACE);
        // Seed default plot series before mounting. A chart initializing itself
        // during a preview must not count as an edit to the user's workspace.
        const inner = previousDraft.current || tutorial ? layoutBindings(l,channels,videoTrackIds).inner : l.inner;
        const base = restoreBindings({...l,inner,outerTree, desk: undefined}, channels);
        const params = new URLSearchParams(window.location.search);
        const desk = sampleStart || params.has("layout") ? null : params.get("desk");
        const chosen = desk === "engineering" || desk === "focus" ? resolveDesk(base, desk) : base;
        const initial = /^wss?:\/\//i.test(pkgKey) && layoutRef.current && collectIds(layoutRef.current.outerTree).has(SINGLETON_LIVE)
          ? {...chosen, outerTree: ensureSingleton(chosen.outerTree, SINGLETON_LIVE)} : chosen;
        // Loading a different source is not an undoable edit.
        layoutRef.current = initial;
        setLayoutState(initial);
        const loop = pkgKey.startsWith("mem:conv/window-") ? undefined : l.timeline?.loop;
        onLoopRegionChange?.(initialClip ?? (loop ? { a: loop[0], b: loop[1] } : null));
      };
      if (pkgKey === "mem:blank") {
        seed({version:2, ...defaultOuter("blank"), inner:{version:1,windows:{},tree:null}});
        return;
      }
      const fromUrl = sampleStart ? null : await layoutFromUrlParam();
      if (cancelled) return;
      if (fromUrl) {
        seed(fromUrl);
        return;
      }
      if (!sampleStart && project && layoutParamRequestsDefault()) {
        seed(initialDemoLayout(project, channels));
        return;
      }
      if (!sampleStart && layoutParamRequestsDefault()) {
        const inner = defaultLayout(channels, videoEntries.map((v) => v.trackId), pkgKey.startsWith("mem:conv/window-"));
        seed({ version: 2, ...defaultOuter(), inner });
        return;
      }
      const cached = loadLayoutV2(pkgKey);
      const saved = project && cached ? migrateDemoGrid(project, channels, cached) : cached;
      if (sampleStart === "sample") {
        previousDraft.current = saved;
      } else if (saved) {
        const ids = collectIds(saved.inner.tree);
        if ([...ids].every((id) => saved.inner.windows[id]) && collectIds(saved.outerTree).has(SINGLETON_WORKSPACE)) {
          const fitted = project ? fitDemo(project, channels, saved) : saved;
          if (project && !sampleStart && !Object.keys(saved.extraWorkspaces ?? {}).length &&
              !visibleLeaves(fitted.inner.tree).some(id => fitted.inner.windows[id]?.type === "scene3d")) {
            previousDraft.current = saved;
            seed(initialDemoLayout(project, channels));
          } else if (fitted.layoutEntry?.startsWith("local:") || sampleStart==="recent") seed(fitted);
          else seed({...fitted,outerTree:upgradeStartDock(fitted.outerTree,!!sample && new URLSearchParams(location.search).has("sample"))});
          return;
        }
      }
      if (project) {
        seed(initialDemoLayout(project, channels));
        return;
      }
      const scenario=scenarioAt(pkgKey);
      if (scenario) {
        const {scenarioLayout}=await import("./showcase/open");
        const initial=await scenarioLayout(scenario,channels,videoTrackIds);
        if(!cancelled)seed(initial);
        return;
      }
      const fromPkg = pkgKey==="mem:live" || pkgKey.startsWith("mem:local/xvp-") || /\.xvseq(?:[?#]|$)/i.test(pkgKey) || /^wss?:\/\//i.test(pkgKey) ? null : await layoutFromPackage(pkgKey);
      if (cancelled) return;
      // A mirror may serve the same bundled drive layout over HTTP. Match the
      // original panel bindings as well as the path before adapting a sidecar.
      const bundled = fromPkg?.inner.windows;
      const mirroredDrive = /^https?:\/\/[^/]+\/samples\/drive\/?(?:[?#].*)?$/.test(pkgKey)
        && bundled?.["plot-2"]?.type === "plot" && bundled["scene3d-1"]?.type === "scene3d"
        && [0,1,2,3].every(id => bundled["video-"+id]?.type === "video" && bundled["video-"+id].bindId === id);
      const drive = sample?.id==="drive" || pkgKey==="/samples/drive" || mirroredDrive;
      if (fromPkg || drive) {
        const packaged = fromPkg ?? {version:2 as const,...defaultOuter(),inner:defaultLayout(channels,videoTrackIds)};
        // Adapt only the built-in demo on first use. User layouts and shared links retain their proportions.
        if (drive && fromPkg && window.innerWidth <= 1366 &&
            typeof fromPkg.inner.tree === "object" && fromPkg.inner.tree?.type === "split" &&
            fromPkg.inner.tree.direction === "column" && fromPkg.inner.tree.children.length === 2) {
          // Reserve the top row for all four cameras. Short plots keep their
          // series in one scrollable row alongside the steering wheel.
          fromPkg.inner.tree.splitPercentages = [41,59];
          const lower = fromPkg.inner.tree.children[1];
          const charts = typeof lower === "object" && lower.type === "split" ? lower.children[1] : undefined;
          if (typeof charts === "object" && charts.type === "split" && charts.direction === "column"
              && charts.children.length === 2 && typeof charts.children[0] === "string"
              && fromPkg.inner.windows[charts.children[0]]?.type === "plot") charts.splitPercentages = [56,44];
        }
        // Older drive packages have the signal but predate the steering panel.
        if (drive) {
          const {driveInstruments} = await import("./layout/layouts");
          if (cancelled) return;
          packaged.inner = driveInstruments(packaged.inner, channels, window.innerWidth < 700);
        }
        // Personal sidecars retain their dock and all panel bindings.
        seed(sample || drive ? {...packaged,...defaultOuter()} : packaged);
        return;
      }
      // Both the local gallery and the public catalogue mark single-instant ROS examples.
      // URL overrides, personal layouts and package layouts have already taken precedence.
      if (sample?.group==="ros" && sample.duration === "snapshot" && sample.url === pkgKey) {
        const snapshot = rosSnapshotLayout(channels);
        if (snapshot) {
          seed(snapshot);
          return;
        }
      }
      // Only specialize on clear robot signals. Other data uses the regular
      // channel-driven default. Neither path prompts for a layout.
      if (sample?.project || channels.some(c=>/JointState|joint_states|OccupancyGrid/i.test(c.topic+" "+c.schemaName))) {
        const {matchProjects,ROBOT_PROJECTS,withProjectLayout}=await import("./layout/layouts");
        if(cancelled)return;
        const tracks=videoEntries.map(v=>v.trackId);
        const project=sample?.project ?? matchProjects(channels,tracks).find(m=>
          ROBOT_PROJECTS.some(id=>m.id===id) && m.score>=125)?.id;
        if(project){
          const base=withProjectLayout(project,channels,tracks,{
            version:2,...defaultOuter(),inner:{version:1,windows:{},tree:null},
          });
          // Only the bundled AMR is known to have differential wheel drive.
          if (sample?.id==="amr" || pkgKey==="/samples/amr") {
            const chassis=Object.values(base.inner.windows).find(w=>w.type==="demoChassis");
            if (chassis) chassis.settings={...chassis.settings,baseDrive:"differential"};
          }
          seed({...base,layoutEntry:"project:"+project});
          return;
        }
      }
      const inner = defaultLayout(channels, videoEntries.map((v) => v.trackId), pkgKey.startsWith("mem:conv/window-"));
      seed({ version: 2, ...defaultOuter(), inner });
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pkgKey, sampleStart, tutorial]);

  // Move keyboard focus once, after the correct tab is visible. Subsequent
  // layout changes, including closing this panel, must not bring it back.
  useEffect(() => {
    const id = tutorialFocus.current;
    if (!id || !layout || layoutOwner.current !== pkgKey) return;
    tutorialFocus.current = undefined;
    const frame = document.querySelector<HTMLElement>(`.xv-tile-frame[data-panel-key="${CSS.escape(id)}"]`);
    if (frame && document.activeElement === document.body) {
      frame.tabIndex = -1;
      frame.focus({preventScroll:true});
    }
  }, [layout, pkgKey]);

  // ---- W6：时间轴的可见范围与循环区间随布局保存 ----
  // 保存过的可见范围。对象身份要稳定：时间轴靠「上层给的值变了」判断要不要照它来——
  // 每次渲染新建对象的话，双击回整段后的那几百毫秒里旧的保存范围会被再套回来
  const savedView = layout?.timeline?.view;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const timelineView = useMemo<TimeRange | null>(() => (savedView ? { a: savedView[0], b: savedView[1] } : null), [savedView?.[0], savedView?.[1]]);
  // 拖动 / 滚轮时时间轴每秒报几十次：攒 400ms 写一次布局，别把整份布局一遍遍写进 localStorage
  const viewCommitRef = useRef<{ timer: ReturnType<typeof setTimeout> | null; latest: TimeRange | null }>({ timer: null, latest: null });
  const onTimelineViewChange = useCallback(
    (v: TimeRange | null) => {
      const st = viewCommitRef.current;
      st.latest = v;
      if (st.timer) return;
      st.timer = setTimeout(() => {
        st.timer = null;
        const next = st.latest;
        setLayout((cur) => {
          if (!cur) return cur;
          const curRange = cur.timeline?.view;
          const same = next ? !!curRange && curRange[0] === next.a && curRange[1] === next.b : !curRange;
          return same ? cur : { ...cur, timeline: { ...cur.timeline, view: next ? [next.a, next.b] : undefined } };
        });
      }, 400);
    },
    [setLayout],
  );
  useEffect(() => () => {
    // 卸载时把攒下的那一次写掉
    if (viewCommitRef.current.timer) clearTimeout(viewCommitRef.current.timer);
  }, []);
  useEffect(() => {
    if (!layout) return;
    setLayout((cur) => {
      if (!cur) return cur;
      const curLoop = cur.timeline?.loop;
      const same = loopRegion ? !!curLoop && curLoop[0] === loopRegion.a && curLoop[1] === loopRegion.b : !curLoop;
      return same ? cur : { ...cur, timeline: { ...cur.timeline, loop: loopRegion ? [loopRegion.a, loopRegion.b] : undefined } };
    });
  }, [loopRegion, layout, setLayout]);

  // 变更即保存
  useEffect(() => {
    if (!detachedView && pkgKey !== "mem:blank" && layout && layoutOwner.current === pkgKey && layoutRef.current === layout) {
      const persist = layout.desk && collectIds(layout.outerTree).has(SINGLETON_SETTINGS)
        ? dismissSettings(layout) : layout;
      if (!layout.desk && (previousDraft.current || tutorialPreview.current)) {
        // The extension API and embedding host must see the on-screen layout.
        if (previewLayout) previewLayout.current = {key:pkgKey,json:JSON.stringify(persist)};
      } else saveLayoutV2(deskKey(pkgKey,layout.desk), persist);
    }
    return () => { if (previewLayout) previewLayout.current = null; };
  }, [detachedView, pkgKey, layout, dismissSettings, previewLayout]);

  // ---- 内层面板画布操作 ----
  const selectWorkspace = useCallback((id:string) => {
    const current=layoutRef.current;
    if(!current || activeId(current)===id) return;
    setLayout(activateWorkspace(current,id));
    setSettingsFor(null);
  },[setLayout]);

  const addWorkspace=useCallback((anchor:string,copy:boolean)=>{
    setLayout(cur=>cur ? newWorkspace(cur,anchor,copy) : cur);
    setSettingsFor(null);
    setOuterRevealKey(k=>k+1);
  },[setLayout]);

  const handleOuter=useCallback((tree:MosaicNode<string>|null,meta?:DockChangeMeta)=>{
    const cur=layoutRef.current;
    if(!cur || !tree)return;
    const ids=collectIds(tree);
    const removed=workspaceIds(cur.outerTree).filter(k=>!ids.has(k));
    if(removed.length){
      if(removed.length===1 && workspaceIds(tree).length)setClosing(removed[0]);
      return;
    }
    if(collectIds(cur.outerTree).has(SINGLETON_SETTINGS) && !ids.has(SINGLETON_SETTINGS)){
      setSettingsFor(null);
      if(cur.desk){setLayout(dismissSettings(cur,tree));return;}
    }
    const target=meta?.type==="tab-active"?getNodeAtPath(tree,[...meta.path,meta.index]):null;
    const next=reconcileOuter(cur,tree,typeof target==="string"?target:undefined);
    if(activeId(next)!==activeId(cur))setSettingsFor(null);
    setLayout(next);
  },[setLayout,dismissSettings]);

  // ---- W3：撤销 / 重做、复制 / 粘贴面板 ----
  /** 普通布局还原结构，相机墙内部布局只还原当前面板（见 dock/history.ts） */
  const stepHistory = useCallback((dir: "undo" | "redo") => {
    const cur = layoutRef.current;
    if (!cur) return;
    const r = dir === "undo" ? undoHistory(historyRef.current, cur) : redoHistory(historyRef.current, cur);
    if (!r) return;
    historyRef.current = r.history;
    const restored = r.layout as unknown as WorkspaceLayoutV2;
    layoutRef.current = restored;
    setLayoutState(restored);
  }, []);
  const undoLayout = useCallback(() => stepHistory("undo"), [stepHistory]);
  const redoLayout = useCallback(() => stepHistory("redo"), [stepHistory]);
  /** 撤销 / 重做有没有可走的：历史的变化一定伴随布局 state 的变化，渲染时读引用即可 */
  const canUndo = historyRef.current.past.length > 0;
  const canRedo = historyRef.current.future.length > 0;

  /** W3：面板剪贴板。只在内存里——不进系统剪贴板（选中文字时 Ctrl+C 仍归浏览器） */
  const [clipboard, setClipboard] = useState<PanelInstance | null>(null);
  const clipboardSource = useRef<object | null>(null);
  const inplaceTargets = (all: boolean) => {
    const current = layoutRef.current;
    const active = current && focusedPanelId(current);
    const win = active && current?.inner.windows[active];
    if (!current || !win || !clipboard || clipboardSource.current !== recordingKey) return [];
    const accepts = (panel: PanelInstance | undefined) => panel?.type === clipboard.type &&
      (panel.type !== "extension" || panel.settings?.extType === clipboard.settings?.extType);
    return all
      ? [...idsOf(current.inner.tree)].filter(id => accepts(current.inner.windows[id]))
      : accepts(win) ? [win.id] : [];
  };
  /** 所选面板 = 最后一次点过的内层面板（onTilePointerDown 记的 settingsFor）；它不在了就退到画布上第一个面板 */
  const focusedPanelId = useCallback((cur: WorkspaceLayoutV2): string | null => {
    if (settingsFor && idsOf(cur.inner.tree).has(settingsFor) && cur.inner.windows[settingsFor]) return settingsFor;
    for (const id of idsOf(cur.inner.tree)) return id;
    return null;
  }, [settingsFor]);
  const copyPanel = useCallback(() => {
    const win = layoutRef.current?.inner.windows[settingsFor ?? ""];
    if (!win) {
      void import("./ui/Toast").then(({ toast }) => toast(t("edit.copyNoFocus"), "danger"));
      return;
    }
    clipboardSource.current = recordingKey;
    setClipboard({ ...win, settings: win.settings ? structuredClone(win.settings) : undefined });
    void import("./ui/Toast").then(({ toast }) => toast(t("edit.copied"), "ok"));
  }, [settingsFor, recordingKey]);
  /** 粘贴：同一类型、同一绑定、同一设置的新面板，贴在所选面板右边（所选面板在 tab 组里就贴在组旁边） */
  const pastePanel = useCallback(() => {
    const clip = clipboard;
    const cur = layoutRef.current;
    if (!clip || !cur) return;
    const anchor = focusedPanelId(cur);
    const id = nextPanelId(clip.type, Object.keys(cur.inner.windows));
    setLayout((c) => {
      if (!c) return c;
      const tree = anchor ? insertBesideId(c.inner.tree, anchor, id, "right") : id;
      if (!tree || tree === c.inner.tree) return c;
      return {
        ...c,
        inner: { ...c.inner, tree, windows: { ...c.inner.windows, [id]: { ...clip, id, settings: clip.settings ? structuredClone(clip.settings) : undefined } } },
      };
    });
    setSettingsFor(id); // 粘贴出来的面板成为所选：连按 Ctrl+V 一路贴下去

  }, [clipboard, focusedPanelId, setLayout]);

  const pasteSettings = (all: boolean) => {
    const targets = inplaceTargets(all);
    if (!clipboard || !targets.length) return;
    if (all && !window.confirm(t("edit.applySettingsConfirm", { count: targets.length }))) return;
    setLayout(cur => {
      if (!cur) return cur;
      const windows = { ...cur.inner.windows };
      for (const id of targets) {
        const panel = windows[id];
        windows[id] = { ...panel, bindId: clipboard.bindId, settings: structuredClone(clipboard.settings) };
      }
      return { ...cur, inner: { ...cur.inner, windows } };
    }, { panel: targets[0], also: targets.slice(1) });
  };

  const nativeLocalPackage = desktop && /^local:desktop(?:$|-bundle\/)/.test(loaded?.info.url ?? "");
  const canPopOut = !detachedView && dataSource?.kind !== "live" && (nativeLocalPackage ||
    /^(?:https?:\/\/|\/(?:samples|ros-samples|cloud\/media)\/)/i.test(pkgKey));
  const popOut = (onlyPanel: boolean) => {
    const current = layoutRef.current;
    if (!current || !canPopOut) return;
    const panel = onlyPanel ? focusedPanelId(current) : null;
    if (onlyPanel && !panel) return;
    const visible = idsOf(panel ?? current.inner.tree);
    const detached = {
      ...current,
      activeWorkspace: undefined,
      extraWorkspaces: undefined,
      ...defaultOuter(),
      inner: {
        ...current.inner,
        tree: panel ?? current.inner.tree,
        windows: Object.fromEntries([...visible].map(id => [id, current.inner.windows[id]])),
      },
    };
    const href = nativeLocalPackage ? new URL(location.pathname, location.origin).href : shareUrlFor(detached, pkgKey);
    if (!href) return;
    const url = new URL(href);
    if (nativeLocalPackage) url.searchParams.set("layout", layoutToShareParam(detached));
    url.searchParams.set("t", String(Math.max(0, (timeNs - t0) / 1e9)));
    url.searchParams.set("view", "detached");
    url.searchParams.set("lang", getLocale());
    const clock = openReviewClock?.();
    if (clock) url.searchParams.set("clock", clock);
    if (desktop) void openReviewWindow(url.searchParams.toString(), nativeLocalPackage ? pkgKey : undefined).catch(() => {
      void import("./ui/Toast").then(({ toast }) => toast(t("view.popoutFailed"), "danger"));
    });
    else window.open(url.href, "_blank", "noopener,popup,width=1152,height=768");
  };

  const addPanel = useCallback((type: PanelType, extType?: string, intent?: DropIntent | null) => {
    // 落点由拖放预览决定时不量：按预览落树
    const sizes = intent ? null : measureInnerTiles();
    setLayout((cur) => {
      if (!cur) return cur;
      const panel = createPanel(type, cur.inner, project, channels, videoTrackIds);
      if (!panel) return cur;
      const { id } = panel;
      if (extType) {
        panel.title = findExtPanel(extType)?.title ?? extType;
        panel.settings = { extType };
      }
      // 没有落点预览时按菜单开面板的规则落树（见 placeNewPanel）
      const fallback = placeNewPanel(cur.inner.tree, id, sizes);
      // 外部拖入带落点预览时按预览落树（预览即落点）；非法意图回退旧行为
      const placed = intent ? insertNodeAtIntent(cur.inner.tree, id, intent) : null;
      const tree = placed && idsOf(placed).has(id) ? placed : fallback;
      return {
        ...cur,
        inner: {
          ...cur.inner,
          tree,
          windows: { ...cur.inner.windows, [id]: panel },
        },
      };
    });

  }, [channels, videoTrackIds, setLayout, project]);

  const dirty = useMemo(() => layout ? unsavedName(pkgKey,layout,channels,videoTrackIds) : undefined, [pkgKey,channels,videoTrackIds,layout]);
  const saveCurrent = useCallback(() => {
    const cur = layoutRef.current;
    if (!cur || !dirty || !saveCopy(pkgKey,dirty,cur)) return false;
    setLayout({...cur});
    return true;
  }, [dirty,pkgKey,setLayout]);
  const applyLayout = useCallback((next:WorkspaceLayoutV2,id:string,force=false) => {
    if (!layoutRef.current || layoutOwner.current!==pkgKey) return;
    if (!force && dirty) {
      setPendingLayout({layout:next,id});
      return;
    }
    setPendingLayout(undefined);
    setLayout(cur=>cur?restoreBindings({...cur,inner:next.inner,outerTree:next.outerTree,
      outerWindows:next.outerWindows,activeWorkspace:next.activeWorkspace,extraWorkspaces:next.extraWorkspaces,layoutEntry:id},channels):cur,"replace");
    if(id)recordLayoutUse(pkgKey,id);
    setSettingsFor(null);
    showDetails(false);
  },[dirty,channels,pkgKey,setLayout]);

  const generateReview=useCallback(()=>{
    const cur=layoutRef.current;
    if(cur)applyLayout({...singleWorkspace(cur),inner:reviewLayout(channels,videoTrackIds)},"auto");
  },[channels,videoTrackIds,applyLayout]);
  const resetInner = useCallback(() => {
    const cur=layoutRef.current;
    if(!cur)return;
    if (project) {
      const next=initialDemoLayout(project,channels);
      applyLayout({...singleWorkspace(cur),inner:next.inner},next.layoutEntry!);
      return;
    }
    const inner=defaultLayout(channels,videoTrackIds,pkgKey.startsWith("mem:conv/window-"));
    applyLayout({...singleWorkspace(cur),inner},"");
  }, [channels,videoTrackIds,pkgKey,project,applyLayout]);

  // ---- 外层单例窗口（已存在不重复创建）----
  const openSingleton = useCallback((id: string) => {
    focusLayoutSearch.current = id === SINGLETON_LAYOUTS;
    setOuterRevealKey((key) => key + 1);
    setLayout((cur) => {
      if (!cur) return cur;
      if (id === SINGLETON_SETTINGS && cur.desk && !collectIds(cur.outerTree).has(id)) {
        const outer = collectIds(cur.outerTree);
        if ([...outer].every(key => [SINGLETON_TOPICS,SINGLETON_TIMELINE,SINGLETON_WORKSPACE,SINGLETON_LIVE].includes(key))) {
          beforeSettings.current = cur.outerTree;
          return {...cur,outerTree:deskTree(cur.desk,window.innerWidth,outer.has(SINGLETON_LIVE),true)};
        }
      }
      // 已存在 → 激活所在 tab；不存在 → 追加新窗口
      if (collectIds(cur.outerTree).has(id)) {
        const focused = focusSingleton(cur.outerTree, id);
        return { ...cur, outerTree: collectIds(focused).has(id) ? focused : ensureSingleton(cur.outerTree, id) };
      }
      const side=contributions("windows").find(c=>"ext:"+c.uid===id)?.defaultDock;
      if(side==="left")return {...cur,outerTree:{type:"split",direction:"row",children:[id,cur.outerTree],splitPercentages:[24,76]}};
      if(side==="bottom")return {...cur,outerTree:{type:"split",direction:"column",children:[cur.outerTree,id],splitPercentages:[74,26]}};
      return { ...cur, outerTree: revealUtility(cur.outerTree, id,window.innerWidth) };
    });
  }, [setLayout]);

  useEffect(()=>{
    const show=()=>openSingleton(SINGLETON_EXTENSIONS);
    window.addEventListener("xv-plugin-settings",show);
    return()=>window.removeEventListener("xv-plugin-settings",show);
  },[openSingleton]);
  const toggleWindow=useCallback((id:string)=>{
    const cur=layoutRef.current;
    const frame = document.querySelector<HTMLElement>(`.xv-tile-frame[data-panel-key="${CSS.escape(id)}"]`);
    if(cur && visibleLeaves(cur.outerTree).includes(id) && frame && frame.offsetHeight>2 && frame.offsetWidth>2){
      handleOuter(removeWindow(cur.outerTree,id));
      setOuterRevealKey(k=>k+1);
    } else openSingleton(id);
  },[handleOuter,openSingleton]);

  const handledLive=useRef(0);
  useEffect(()=>{
    if(!layout || !liveConnectReq || liveConnectReq.protocol==="disconnect" || handledLive.current===liveConnectReq.seq)return;
    handledLive.current=liveConnectReq.seq;
    if(!collectIds(layout.outerTree).has(SINGLETON_LIVE))openSingleton(SINGLETON_LIVE);
  },[layout,liveConnectReq,openSingleton]);

  // ---- 设置写回 ----
  const onBindChange = useCallback((instanceId: string, channelId: number | null) => {
    setLayout((cur) => {
      if (!cur) return cur;
      const win = cur.inner.windows[instanceId];
      if (!win) return cur;
      const ch = channels.find(c => win.type === "video" ? c.kind === "video" && c.trackId === channelId : c.id === channelId);
      const settings = { ...(win.settings ?? {}) };
      if (win.bindId !== channelId && (win.type === "states" || win.type === "gauge")) delete settings.pa;
      if (win.type === "map") {
        settings.unbound = channelId === null;
        settings.mapPrimary = {topic:ch?.topic};
      }
      if (isRobotPanel(win.type)) {
        delete settings.channel;
        settings.unbound = channelId === null;
      }
      if (isDriving(win.type)) {
        settings.unbound=false;
        delete settings.reviewTopic;
        delete settings.reviewSource;
        settings.drivePin=ch?{topic:ch.topic,schemaName:ch.schemaName??"",encoding:ch.encoding}:undefined;
      }
      if (win.type === "trajectory") settings.unbound = channelId === null;
      if (availableType(win.type)) {
        settings.unbound=false;
        if(ch) settings.device=scope(ch);
      }
      if (win.type === "scene3d" && channelId === null) settings.sceneChannels = [];
      // 3D 场景同步 solo 到该 topic
      if (win.type === "scene3d" && channelId !== null) settings.sceneChannels = [channelId];
      return {
        ...cur,
        inner: {
          ...cur.inner,
          windows: {
            ...cur.inner.windows,
            [instanceId]: win.titleMode === "custom" ? { ...win, bindId: channelId, settings }
              : { ...win, bindId: channelId, title: undefined, titleMode:"topic", settings },
          },
        },
      };
    },(layoutRef.current?.inner.windows[instanceId]?.type==="map" ||
      isRobotPanel(layoutRef.current?.inner.windows[instanceId]?.type ?? "") ||
      isDriving(layoutRef.current?.inner.windows[instanceId]?.type ?? "")) ? {panel:instanceId} : undefined);
  }, [channels, setLayout]);

  // 通用设置写回（schema 字段）：值存进 win.settings[key]，随布局持久化
  const onSettingChange = useCallback((instanceId: string, key: string, value: unknown) => {
    const type=layoutRef.current?.inner.windows[instanceId]?.type;
    if (type && isDriving(type) && (key==="driveAll" || key==="driveReset")) {
      const layout=layoutRef.current!;
      const targets=key==="driveAll"?[...idsOf(layout.inner.tree)].filter(id=>isDriving(layout.inner.windows[id]?.type)):[instanceId];
      setLayout(cur=>{
        if(!cur)return cur;
        const windows={...cur.inner.windows};
        for(const id of targets){
          const win=windows[id];
          if(!win||!isDriving(win.type))continue;
          const settings={...win.settings,driveProfile:key==="driveAll"?value:undefined,
            drivePin:undefined,unbound:false,reviewTopic:undefined};
          windows[id]={...win,bindId:null,settings};
        }
        return {...cur,inner:{...cur.inner,windows}};
      },{panel:instanceId,also:targets.filter(id=>id!==instanceId)});
      return;
    }
    const wall = type === "wall";
    const group = wall && document.activeElement?.matches("[data-wall-row] input[type=text]")
      ? document.activeElement.closest<HTMLElement>("[data-wall-row]")?.dataset.wallRow : undefined;
    setLayout((cur) => {
      if (!cur) return cur;
      const win = cur.inner.windows[instanceId];
      if (!win) return cur;
      if (Object.is(win.settings?.[key], value)) return cur;
      const settings = { ...win.settings, [key]: value };
      const resetDevice=(key==="device"||key==="reviewSource") && (availableType(win.type)||isDriving(win.type))
        || key==="driveProfile" && isDriving(win.type);
      if(isDriving(win.type)&&(key==="driveProfile"||key==="reviewTopic"))delete settings.drivePin;
      if(resetDevice) {settings.unbound=false;settings.singleTopic=false;delete settings.reviewTopic;}
      if(key==="reviewSource"){delete settings.device;delete settings.drivePin;}
      if(key==="reviewTopic"){
        settings.unbound=false;
        delete settings.device;
      }
      const next=resetDevice?{...win,title:win.titleMode==="custom"?win.title:undefined,bindId:null,settings}:{...win,settings};
      return { ...cur, inner: { ...cur.inner, windows: { ...cur.inner.windows, [instanceId]: next } } };
    },wall ? {panel:instanceId,group} : type==="map" ? {
      panel:instanceId,group:document.activeElement?.matches("[data-map-field], [data-map-input]") ?
        key+"-"+document.activeElement.getAttribute("aria-label") : undefined,
    } : type === "scene3d" && key === "sceneStyle" ? {
      // Only coalesce consecutive edits from the same mounted input (e.g. dragging one color swatch).
      panel: instanceId, group: document.activeElement?.getAttribute("data-scene-edit") ?? undefined,
    } : (availableType(type??"") || isDriving(type??"") || isRobotPanel(type ?? "") ||
        (type === "scene3d" && ["robot", "models", "spatialView", "spatialLayers", "visibility"].includes(key)) ||
        (type === "version" && key === "visibility")) ? {panel:instanceId} : undefined);
  }, [setLayout]);

  const onVisibilityChange = useCallback((instanceId: string, key: keyof Visibility3D, value: boolean) => {
    const win = layoutRef.current?.inner.windows[instanceId];
    if (!win) return;
    const visibility = visibilityOf(win);
    if (visibility[key] !== value) onSettingChange(instanceId, "visibility", {...visibility, [key]: value});
  }, [onSettingChange]);

  const modelOwner = useMemo(() => layout && layoutOwner.current===pkgKey
    ? [...idsOf(layout.inner.tree)].map(k=>layout.inner.windows[k]).find(w=>w?.type==="scene3d") : undefined, [layout, pkgKey]);
  useRobotLayout(dataSource, channels, modelOwner, onSettingChange);

  const onSceneChannelsChange = useCallback((instanceId: string, chans: number[]) => {
    setLayout((cur) => {
      if (!cur) return cur;
      const win = cur.inner.windows[instanceId];
      if (!win) return cur;
      const settings = { ...(win.settings ?? {}) };
      settings.sceneChannels = chans;
      const bindId=win.bindId!=null&&chans.includes(win.bindId)?win.bindId:chans[0]??null;
      return { ...cur, inner: { ...cur.inner, windows: { ...cur.inner.windows, [instanceId]: { ...win, bindId, settings, title: bindId === win.bindId ? win.title : undefined } } } };
    });
  }, []);

  // ---- 内层磁贴渲染（面板）----
  /** 按通道的推荐类型新建面板并绑定它（Topics 的「+」与拖到空白处都走这里） */
  const addPanelForChannel = useCallback(
    (ch: ChannelLike, intent?: DropIntent | null) => {
      const type: PanelType = recommendedPanel(ch);
      const sizes = intent ? null : measureInnerTiles();
      setLayout((cur) => {
        if (!cur) return cur;
        // video 绑轨；其它面板绑通道
        const bindId = type === "video" ? (ch.trackId ?? null) : ch.id;
        const id = nextPanelId(type, Object.keys(cur.inner.windows));
        const root = cur.inner.tree;
        const fallback = placeNewPanel(root, id, sizes);
        const placed = intent ? insertNodeAtIntent(root, id, intent) : null;
        const tree = placed && idsOf(placed).has(id) ? placed : fallback;
        return {
          ...cur,
          inner: { ...cur.inner, tree, windows: { ...cur.inner.windows, [id]: { id, type, bindId, titleMode:"topic", settings:type==="map"?{mapPrimary:{topic:ch.topic}}:undefined } } },
        };
      });
    },
    [setLayout],
  );

  // Topics 拖放：落在已有面板上换绑定（面板接受该通道时），否则按推荐类型新建面板。
  // 面板库（U2）拖的是 text/x-xv-panel-type：落到画布任何位置都按类型新建
  const onTopicDrop = useCallback(
    (e: React.DragEvent) => {
      const owner=(e.target as HTMLElement).closest<HTMLElement>("[data-workspace-id]")?.dataset.workspaceId;
      if(owner)selectWorkspace(owner);
      const panelType = e.dataTransfer.getData("text/x-xv-panel-type");
      const dockIntent = dockIntentRef.current;
      if (panelType) {
        e.preventDefault();
        e.stopPropagation();
        const ext=e.dataTransfer.getData("text/x-xv-extension");
        if(panelType==="extension"){
          if(findExtPanel(ext))addPanel("extension",ext,dockIntent);
        }else if(Object.hasOwn(PANEL_LABEL,panelType))addPanel(panelType as PanelType, undefined, dockIntent);
        return;
      }
      const raw = e.dataTransfer.getData("text/x-xv-channel");
      if (!raw) return;
      e.preventDefault();
      e.stopPropagation();
      let ch: ChannelLike | undefined;
      try {
        const { channelId } = JSON.parse(raw) as { channelId: number };
        ch = channels.find((c) => c.id === channelId);
      } catch {
        return;
      }
      if (!ch) return;
      const panelEl = (e.target as HTMLElement).closest("[data-panel-id]");
      const win = panelEl ? layout?.inner.windows[panelEl.getAttribute("data-panel-id") ?? ""] : undefined;
      if (!win && !(e.target as HTMLElement).closest("[data-xv-workspace]")) return; // 只在工作区窗格里生效
      if (win && panelAcceptsChannel(win.type, ch)) {
        const binding = win.type === "video" ? ch.trackId : ch.id;
        if (binding != null && binding >= 0) onBindChange(win.id, binding);
        return;
      }
      addPanelForChannel(ch, dockIntent);
    },
    [channels, layout, onBindChange, addPanelForChannel, addPanel, selectWorkspace],
  );

  // 点任意面板就把设置窗口切到它（设置窗口开着时尤其有用；点已经选中的面板是空操作）
  const onTilePointerDown = useCallback((e: React.PointerEvent) => {
    const owner=(e.currentTarget as HTMLElement).dataset.workspaceId;
    if(owner)selectWorkspace(owner);
    const el = (e.target as HTMLElement).closest("[data-panel-id]");
    if (!el) return;
    const id = el.getAttribute("data-panel-id");
    if (id && el !== e.currentTarget) setSettingsFor((cur) => (cur === id ? cur : id));
  }, [selectWorkspace]);

  /** 内层工作区外部拖拽（面板库/Topics）的落点意图：DockLayout 预览时写入，onTopicDrop 消费 */
  const dockIntentRef = useRef<DropIntent | null>(null);

  // D2 增量 2：稳定化传给 PlotPanel 的 worker 引用。
  // 此前在 renderTileInner 内联构造新对象，播放期 10Hz timeNs 更新会触发 PlotPanel
  // 每 100ms 重跑整段 numeric_series，把共用视频 worker 队列彻底堵死。
  const plotWorker = useMemo(
    () =>
      dataSource && (dataSource as { kind?: string }).kind !== "live" && frameSource?.workerRpc
        ? {
            rpc: frameSource.workerRpc.bind(frameSource),
            syncPack: frameSource.syncPack ? frameSource.syncPack.bind(frameSource) : async () => {},
          }
        : undefined,
    [dataSource, frameSource],
  );

  const openField=useCallback<ReviewProps["open"]>((type,bindId,path)=>{
    const sizes=measureInnerTiles();
    setLayout(cur=>{
      if(!cur)return cur;
      const id=nextPanelId(type,Object.keys(cur.inner.windows));
      const settings=type==="plot"?{series:[{channelId:bindId,path,filter:""}]}:path?{pa:path}:undefined;
      const win={id,type,bindId,settings};
      return {...cur,inner:{...cur.inner,tree:placeNewPanel(cur.inner.tree,id,sizes),windows:{...cur.inner.windows,[id]:win}}};
    });
  },[setLayout]);
  const settingsOpen = useMemo(() => !!layout?.outerTree && visibleLeaves(layout.outerTree).includes(SINGLETON_SETTINGS), [layout?.outerTree]);
  const settingsButton = useCallback((id: string) => (
      <Button
        key="panel-settings"
        variant="ghost"
        icon="sliders"
        className="xv-panel-settings-btn"
        title={t("settings.title")}
        aria-label={t("settings.titleAria")} aria-pressed={settingsFor === id && settingsOpen}
        onClick={(e) => {
          e.stopPropagation();
          setSettingsFor(id);
          openSingleton(SINGLETON_SETTINGS);
        }}
      />
    ), [settingsFor, settingsOpen, openSingleton, lang]);
  const renderTileInner = useCallback((id: string, path: MosaicPath) => {
    const win = layout?.inner.windows[id];
    if (!win) return <div className="xv-panel-placeholder" style={{ padding: "var(--xv-space-12)" }}>{t("win.unknown")} {id}</div>;
    const instrument = instruments.find(p=>p.type===win.type);
    const professional=isPro(win.type)||(availableType(win.type)&&!supportsInstrument(project,win.type));
    const gear = professional || !instrument || hasAppearance(win.type) ? settingsButton(id) : null;
    const content = (() => {
      if(isDriving(win.type))return <Suspense fallback={null}>
        <DrivingPanel win={win} type={win.type} ds={dataSource} channels={channels} timeNs={timeNs} t0={t0} t1={t1}
          onSeek={onSeek} playing={!!playing} toggle={onTogglePlay} region={onLoopRegionChange}/>
      </Suspense>;
      if(professional)return <Suspense fallback={null}>
        <DevicePanel win={win} ds={dataSource} channels={channels} timeNs={timeNs} t0={t0} t1={t1}
          en={lang!=="zh"} onSeek={onSeek} playing={!!playing} pause={onTogglePlay}
          set={(key,value)=>onSettingChange(win.id,key,value)}/>
      </Suspense>;
      if (instrument) {
        if (!supportsInstrument(project,win.type) || !channels.some(c=>c.id===win.bindId && c.topic===instrument.topic)) {
          return <div role="status" className="xv-panel-placeholder">{t("demo.sourceRequired")}</div>;
        }
        return <Suspense fallback={null}>
          <TelemetryPanel kind={instrument.kind} settings={win.settings} time={(timeNs-t0)/1e9} playing={playing} startNs={t0}
            onSeek={seconds=>onSeek?.(t0+Math.round(seconds*1e9))}/>
        </Suspense>;
      }
      switch (win.type) {
        case "video": {
          const entry = videoEntries.find((v) => v.trackId === win.bindId);
          if (!entry || !frameSource) {
            return (
              <div className="xv-panel-placeholder" style={{ aspectRatio: "832/640" }}>
                {t("panel.waitFirstFrame")}
              </div>
            );
          }
          if(typeof win.settings?.overlay2D==="number"||typeof win.settings?.overlayScene==="number")return (
            <ImagePanel key={pkgKey} video={{pkg,source:frameSource,trackId:entry.trackId,frameIndex:entry.frameIndex,playing}}
              linkedObject={linkedObject} onLinkObject={onLinkObject} ds={dataSource??null} channels={channels} channelId={null} timeNs={timeNs}
              overlaySceneChannel={typeof win.settings?.overlayScene==="number"?win.settings.overlayScene:null}
              calibChannel={typeof win.settings?.calibChannel==="number"?win.settings.calibChannel:null}
              settings={win.settings} onSettingChange={(k,v)=>onSettingChange(win.id,k,v)}/>
          );
          return <VideoPanel key={pkgKey} pkg={pkg} source={frameSource} trackId={entry.trackId} frameIndex={entry.frameIndex} playing={playing}
            mediaRenderer={win.settings?.mediaRenderer} />;
        }
        case "raw":
          return (
            <RawPanel onDerived={onDerived} generated={generated} stopDerived={stopDerived} linkedObject={linkedObject}
              ds={dataSource ?? null} channels={channels} channelId={win.bindId} timeNs={timeNs}
              settings={win.settings ?? EMPTY_PANEL_SETTINGS} onSettingChange={(k, v) => onSettingChange(win.id, k, v)}
            />
          );
        case "plot":
          if (deferHistory) return <div className="xv-panel-placeholder">{t("player.loadingHistory")}</div>;
          return (
            <PlotPanel
              targetCurve={activeTarget?.curve} targetObject={activeTarget?.object}
              targetReports={reports} onTarget={onLinkObject}
              view={timelineView}
              ds={dataSource ?? null} channels={channels} t0={t0} t1={t1} timeNs={timeNs} onSeek={onSeek} vars={vars} pkgUrl={pkgKey}
              worker={plotWorker}
              settings={win.settings ?? EMPTY_PANEL_SETTINGS} onSettingChange={(k, v) => onSettingChange(win.id, k, v)}
            />
          );
        case "scene3d":
          if (deferHistory) return <div className="xv-panel-placeholder">{t("panel.waitFirstFrame")}</div>;
          return (
            <Scene3DPanel linkedObject={linkedObject} onLinkObject={onLinkObject} playing={playing} panelId={win.id}
              ds={dataSource ?? null}
              channels={channels}
              channelId={win.bindId}
              timeNs={timeNs}
              visibility={visibilityOf(win)}
              onGridChange={(enabled) => onVisibilityChange(id, "grid", enabled)}
              robotFixedFrame={typeof win.settings?.robotFixedFrame === "string" ? win.settings.robotFixedFrame : undefined}
              sceneChannels={sceneChannelsOf(win, win.bindId)}
              pkgUrl={pkgKey}
              onTopicSolo={(soloId) => onBindChange(id, soloId)}
            />
          );
        case "image": {
          // B8：自动配对 3D 场景通道与相机标定通道（可在设置里改绑定）
          const sceneWin = Object.values(layout?.inner.windows ?? {}).find((w) => w.type === "scene3d");
          const calibCh =
            (win.settings?.calibChannel as number | undefined) ??
            null;
          return (
            <ImagePanel playing={playing} linkedObject={linkedObject} onLinkObject={onLinkObject}
              ds={dataSource ?? null}
              pkgUrl={pkgKey}
              channels={channels}
              channelId={win.bindId}
              timeNs={timeNs}
              overlaySceneChannel={(win.settings?.overlayScene as number | undefined) ?? sceneWin?.bindId ?? null}
              calibChannel={calibCh}
              annotateColor={(win.settings?.annotateColor as string | undefined) ?? ""}
              settings={win.settings}
              onSettingChange={(k, v) => onSettingChange(win.id, k, v)}
            />
          );
        }
        case "log":
          return (
            <LogPanel onSeek={onSeek}
              ds={dataSource ?? null} channels={channels} channelId={win.bindId} timeNs={timeNs}
              settings={win.settings ?? EMPTY_PANEL_SETTINGS} onSettingChange={(k, v) => onSettingChange(win.id, k, v)}
            />
          );
        case "table":
          return (
            <TablePanel
              ds={dataSource ?? null} channels={channels} channelId={win.bindId} timeNs={timeNs}
              settings={win.settings ?? EMPTY_PANEL_SETTINGS} onSettingChange={(k, v) => onSettingChange(win.id, k, v)}
            />
          );
        case "gauge":
          return <GaugePanel initialPath={String(win.settings?.pa??"")} initialChannel={win.bindId} indicator={win.settings?.indicator === true} ds={dataSource ?? null} channels={channels} timeNs={timeNs} />;
        case "diagnostics":
          return <DiagnosticsPanel key={win.bindId ?? "all"} onSeek={onSeek} ds={dataSource ?? null} channels={win.bindId == null ? channels : channels.filter(c => c.id === win.bindId)} timeNs={timeNs} />;
        case "states":
          return <StatesPanel ds={dataSource ?? null} channels={channels} t0={t0} t1={t1} timeNs={timeNs} onSeek={onSeek} />;
        case "audio":
          return <AudioPanel ds={dataSource ?? null} channels={channels} channel={win.bindId}
            bind={cid=>onBindChange(win.id,cid)} timeNs={timeNs} playing={playing} speed={speed} onSeek={onSeek}/>;
        case "wall":
        case "health":
        case "signals":
        case "inspect":
        case "version":
        case "library":
          return <Suspense fallback={<div className="xv-panel-placeholder">{t("player.loadingHistory")}</div>}>
            <ReviewPanel wallCatalog={wallCatalog} deferHistory={deferHistory} versions={versions} offsetVersion={offsetVersion} key={pkgKey} win={win} ds={dataSource??null} pkg={pkg} source={frameSource} entries={videoEntries} playing={!!playing}
              layout={layout!} annotations={annotations} url={pkgKey}
              linkedObject={linkedObject} onLinkObject={onLinkObject}
              channels={channels} timeNs={timeNs} t0={t0} t1={t1} seek={onSeek}
              mark={(ns,note,end)=>addAnnotation(ns,note,undefined,end)} open={openField}
              set={(k,v)=>onSettingChange(win.id,k,v)} />
          </Suspense>;
        case "topicGraph":
          return <Suspense fallback={<div className="xv-panel-placeholder">{t("app.loading")}</div>}><TopicGraphPanel graph={graph} channels={channels} windows={layout!.inner.windows} open={addPanelForChannel} lang={lang}/></Suspense>;
        case "map":
          return <Suspense fallback={<div className="xv-panel-placeholder">{t("player.loadingHistory")}</div>}>
            <MapPanel key={pkgKey} win={win} ds={dataSource??null} channels={channels} timeNs={timeNs}
              targetReports={reports} activeTarget={activeTarget} onTarget={onLinkObject}
              t0={t0} t1={t1} worker={plotWorker} onSeek={onSeek}
              bind={channel=>onBindChange(win.id,channel)} set={(key,value)=>onSettingChange(win.id,key,value)}/>
          </Suspense>;
        case "trajectory":
          return (
            <Suspense fallback={<div className="xv-panel-placeholder">{t("app.loading")}</div>}>
              <TrajectoryPanel
                ds={dataSource ?? null}
                channels={channels}
                timeNs={timeNs}
                t0={t0}
                pkgUrl={pkgKey}
                settings={win.settings}
                onSettingChange={(k, v) => onSettingChange(win.id, k, v)}
              />
            </Suspense>
          );
        case "query":
          return <QueryPanel ds={dataSource ?? null} channels={channels} t0={t0} t1={t1} onSeek={onSeek} />;
        case "markdown":
          return <MarkdownPanel settings={win.settings ?? EMPTY_PANEL_SETTINGS} onSettingChange={(k, v) => onSettingChange(win.id, k, v)} />;
        case "extension": {
          const extType = String(win.settings?.extType ?? "");
          return <SandboxPanel extType={extType} instance={win.id} settings={win.settings} />;
        }
        default: {
          if (!isRobotPanel(win.type)) return null;
          return <Suspense fallback={<div className="xv-panel-placeholder">{t("player.loadingHistory")}</div>}>
            <RobotPanel key={pkgKey} win={win} ds={dataSource ?? null} url={pkgKey} playing={!!playing}
              channels={channels} timeNs={timeNs} t0={t0} t1={t1} seek={onSeek} open={openField}
              linkedObject={linkedObject} onLinkObject={onLinkObject}
              mark={(ns,note,end)=>addAnnotation(ns,note,undefined,end)}
              set={(k,v)=>k==="channel" ? onBindChange(win.id,typeof v==="number" ? v : null) : onSettingChange(win.id,k,v)}/>
          </Suspense>;
        }
      }
    })();
    return (
      <DockWindow
        path={path}
        key={win.type !== "extension" ? win.id : `${win.id}-${packEpoch}`}
        title={<><Icon name={win.type==="extension"?pluginIcon(findExtPanel(String(win.settings?.extType))?.icon,String(win.settings?.extType).split("/")[0]):instrument?.icon ?? PANEL_LIBRARY.find(p=>p.type===win.type)?.icon ?? "box"} size={15}/><span className="xv-panel-name">{panelTitle(win, channels, videoTrackIds)}</span></>}
        className={`xv-mosaic-window xv-mosaic-window--panel xv-panel-kind--${win.type}${settingsFor === win.id ? " is-selected" : ""}`}
        // 自定义控件（⚙ 设置 + 最大化 + 关闭），替换 Blueprint 空白按钮
        toolbarControls={[<PanelGuide key="guide" id={win.type} locale={lang}/>, gear, <WindowControls key="wc" />]}
      >
        <div data-panel-id={win.id} data-panel-type={win.type} className="xv-panel-content"
          data-panel-topic={win.bindId != null && (win.type==="video" || win.type==="image")
            ? wallCatalog.byKey.get((win.type==="video"?"v":"i")+win.bindId)?.topic : undefined}>
          <PanelBoundary source={pkgKey} binding={win.bindId} kind={win.type}>
            <PanelControlsProvider win={win} packEpoch={packEpoch} bind={onBindChange} set={onSettingChange}>
              {content}
            </PanelControlsProvider>
            {win.type==="video"&&<PluginSurface kind="imageOverlays"
              timeNs={timeNs} panel="video" source={pkgKey} topic={wallCatalog.byKey.get("v"+win.bindId)?.topic}/>}
          </PanelBoundary>
        </div>
      </DockWindow>
    );
  }, [onLoopRegionChange,extRevision,onDerived,generated,stopDerived,project, settingsButton, speed, versions, offsetVersion, annotations, addAnnotation, openField, onBindChange, onVisibilityChange, graph, addPanelForChannel, linkedObject, reports, activeTarget, deferHistory, timelineView, layout, settingsFor, pkg, pkgKey, channels, timeNs, t0, t1, frameSource, videoEntries, videoTrackIds, wallCatalog, playing, plotWorker, packEpoch, vars, onSeek, onTogglePlay, openSingleton, onSettingChange, dataSource, lang]);

  /**
   * 把标签组里「当前活动 tab」拆成独立窗格：摘出该 key，与剩余组横向并列。
   * 拆出后窗口标题恢复可拖拽（mosaic 只对 tabs 节点内的窗口禁用拖拽/落点）。
   */
  const detachTab = useCallback((tree: MosaicNode<string> | null, path: MosaicPath): MosaicNode<string> | null => {
    if (!tree) return tree;
    const walk = (node: MosaicNode<string>, depth: number): MosaicNode<string> => {
      if (depth === path.length) {
        if (typeof node === "string" || node.type !== "tabs") return node;
        const active = node.tabs[Math.min(node.activeTabIndex, node.tabs.length - 1)];
        const rest = node.tabs.filter((t) => t !== active);
        if (!active || rest.length === 0) return node;
        const restNode: MosaicNode<string> =
          rest.length === 1 ? rest[0] : { type: "tabs", tabs: rest, activeTabIndex: 0 };
        return { type: "split", direction: "row", children: [restNode, active], splitPercentages: [60, 40] };
      }
      if (typeof node === "string") return node;
      if (node.type !== "split") return node;
      const idx = path[depth];
      return { ...node, children: node.children.map((c, i) => (i === idx ? walk(c, depth + 1) : c)) };
    };
    return walk(tree, 0);
  }, []);

  const resetOuter = useCallback(() => {
    setLayout(cur=>{
      if(!cur)return cur;
      const defaults=defaultOuter(pkgKey === "mem:blank" ? "blank" : "source");
      const ids=workspaceIds(cur.outerTree).filter(k=>k!==SINGLETON_WORKSPACE);
      let outerTree=ids.length?mergeWithLeaf(defaults.outerTree,SINGLETON_WORKSPACE,ids)!:defaults.outerTree;
      if(collectIds(cur.outerTree).has(SINGLETON_LIVE))outerTree=ensureSingleton(outerTree,SINGLETON_LIVE);
      return {...cur,...defaults,outerTree:focusSingleton(outerTree,activeId(cur))};
    });
  }, [pkgKey, setLayout]);

  const detachOuterTab = useCallback(
    (path: MosaicPath) => setLayout((cur) => (cur ? { ...cur, outerTree: detachTab(cur.outerTree, path) as MosaicNode<string> } : cur)),
    [detachTab],
  );
  const detachInnerTab = useCallback((id:string,path:MosaicPath)=>
    setLayout(cur=>cur?updateWorkspace(cur,id,detachTab(workspaceTree(cur,id),path)):cur),[detachTab,setLayout]);

  /** 合并 tab 后标签页显示的名称（默认实现是英文 "Tab <key>"）。 */
  const tabTitle = useCallback(
    (key: string) => {
      if (isWorkspaceId(key)) return key===SINGLETON_WORKSPACE ? t("view.workspace") : t("view.workspace")+" "+key.slice(10);
      if (key === SINGLETON_TIMELINE) return t("view.timeline");
      if(windowId.test(key))return contributions("windows").find(c=>"ext:"+c.uid===key)?.title??key.slice(4);
      const outer = VIEW_SINGLETONS[key];
      if (outer) return t(outer.title);
      const win = layout?.inner.windows[key];
      return win ? panelTitle(win, channels, videoTrackIds) : key;
    },
    [layout, channels, videoTrackIds,lang,extRevision],
  );

  // U4 消息热度（概览条/轨道的分布底纹）：全量逐通道扫描太重，
  // 用 GOP 关键帧密度做代理——视频为主的包里它就是数据分布的真实形状
  const heat = useMemo(() => {
    if (!keyframeTimes || keyframeTimes.length === 0) return undefined;
    const BUCKETS = 120;
    const span = t1 - t0;
    if (span <= 0) return undefined;
    const out = new Array<number>(BUCKETS).fill(0);
    for (const t of keyframeTimes) {
      const i = Math.min(BUCKETS - 1, Math.max(0, ((t - t0) / span * BUCKETS) | 0));
      out[i]++;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyframeTimes, t0, t1]);

  // Direct package links use the recorded layout without gallery exercise controls.
  const directDrive = useMemo(() => sample?.id==="drive" && !sampleStart && !new URLSearchParams(location.search).has("sample"), [sample?.id,sampleStart,pkgKey]);
  const landmarks = useMemo(()=>directDrive ? undefined : sampleMoments(sample?.id,lang),[sample?.id,lang,directDrive]);
  const momentProject = project ?? (pkgKey==="/samples/humanoid" ? "humanoid" : undefined);
  const momentTimes = useMemo(() => momentProject
    ? (momentProject==="humanoid"?humanMoments:demos[momentProject].moments).map(([seconds]) => t0 + Math.round(seconds * 1e9))
    : landmarks?.map(({at})=>t0+Math.round(at*1e9)), [momentProject, t0, landmarks]);
  const analysisButton=sample && layout && hasAnalysis(sample.id,channels) && <Button size="sm" data-analysis-view=""
    icon="line-chart" onClick={()=>{
      const inner=analysisView(sample.id,channels,layout.inner);
      if(inner)applyLayout({...singleWorkspace(layout),inner},"");
    }}>{sampleWords(exerciseLabels.analysis,lang)}</Button>;
  const guideButton=!directDrive && sample && galleryIds.has(sample.id) && <Button size="sm" data-exercise-guide="" icon="book-open"
    title={sampleWords(guideText.guide,lang)} onClick={()=>showProjectGuide(pkgKey)}/>;
  const timelineContent = (
    <div className="xv-timeline-content" data-fixed-height-content>
      <PluginSurface kind="timelineTracks" panel="timeline" source={pkgKey} timeNs={timeNs} start={timelineView?.a??t0} end={timelineView?.b??t1}/>
      <Timeline key={pkgKey} source={dataSource} channels={channels} markEvent={(ns,note,end)=>addAnnotation(ns,note,undefined,end)}
        startNs={t0}
        endNs={t1}
        playheadNs={timeNs}
        keyframeTimes={keyframeTimes}
        momentTimes={momentTimes}
        bufferedTracks={bufferedTracks}
        annotations={annotations}
        heat={heat}
        onSeek={(t) => onSeek?.(t)}
        playing={playing}
        onTogglePlay={onTogglePlay}
        onReplay={onReplay}
        loop={loop}
        onToggleLoop={onToggleLoop}
        speed={speed}
        onSpeedChange={onSpeedChange}
        loopRegion={loopRegion}
        onLoopRegionChange={onLoopRegionChange}
        view={timelineView}
        onViewChange={onTimelineViewChange}
        onStep={onStep}
      />
      {guideSource===pkgKey && sample && <Suspense fallback={null}>
        <ProjectGuide sample={sample} close={()=>showProjectGuide(undefined)} go={seconds=>{
          if(playing) onTogglePlay?.();
          onSeek?.(t0+Math.round(seconds*1e9));
        }}/>
      </Suspense>}
      {momentProject && <DemoMoments children={<>{analysisButton}{guideButton}</>} project={momentProject} seconds={(timeNs-t0)/1e9} jump={seconds=>{
        if (playing) onTogglePlay?.();
        onSeek?.(t0+Math.round(seconds*1e9));
      }}/>}
      {sample?.id==="streaming" && layout && <div className="xv-panel-tools" data-stream-views="">
        {(["scene3d","wall","health"] as const).map((type,index)=>
          <Button key={type} size="sm" data-stream-view={index} onClick={()=>{
            applyLayout({...singleWorkspace(layout),inner:streamLayout(channels,index)},"");
          }}>{t(PANEL_LABEL[type])}</Button>)}
      </div>}
      {!momentProject && !landmarks && guideButton}
      {!momentProject && landmarks && <SampleMoments children={<>{analysisButton}{guideButton}</>} id={sample?.id} ds={dataSource??undefined} events={landmarks} seconds={(timeNs-t0)/1e9} jump={seconds=>{
        if (playing) onTogglePlay?.();
        onSeek?.(t0+Math.round(seconds*1e9));
      }}/>}
      {!momentProject&&!landmarks&&layout&&dataSource&&dataSource.kind!=="live"&&Object.values(layout.inner.windows).some(w=>isPro(w.type))&&
        <Suspense fallback={null}><DeviceEvents key={pkgKey} ds={dataSource} channels={channels} windows={layout.inner.windows}
          time={timeNs} t0={t0} jump={at=>{if(playing)onTogglePlay?.();onSeek?.(at);}}/></Suspense>}
    </div>
  );
  const currentName=layout?.layoutEntry ? (layout.layoutEntry.startsWith("local:") ? layout.layoutEntry.slice(6)
    : exampleName(pkgKey,layout.layoutEntry)) : undefined;
  const workspaceActions=useCallback((id:string)=><div className="xv-space-tools">
    <Button variant="ghost" icon="plus" size="sm" data-workspace-add="" title={t("shell.new")} aria-label={t("shell.new")} onClick={()=>addWorkspace(id,false)}/>
    <Button variant="ghost" icon="copy" size="sm" data-workspace-copy="" title={t("shell.duplicate")} aria-label={t("shell.duplicate")} onClick={()=>addWorkspace(id,true)}/>
    <Button className="xv-current-layout" size="sm" variant="ghost" icon="plan" title={currentName??t("view.layouts")} onClick={()=>openSingleton(SINGLETON_LAYOUTS)}>
      <span>{currentName??t("shell.layout")}{dirty?" *":""}</span>
    </Button>
  </div>,[addWorkspace,openSingleton,currentName,dirty,lang]);
  const videoBound = useMemo(() => new Set([...idsOf(layout?.inner.tree??null)].map(k=>layout!.inner.windows[k])
      .filter(w=>w?.type==="video").map(w=>w.bindId)), [layout?.inner]);

  // The layout library can contain dozens of previews. Keep its DOM and
  // handlers stable while playing, including when it shares a tab group.
  // Its own search, storage, registry and gallery subscriptions remain live.
  const undoReplacement = historyRef.current.past.at(-1)?.replace ? undoLayout : undefined;
  const layoutsDock = useMemo(() => layout && (
    <DemoDock key={pkgKey} project={project} url={pkgKey} layout={layout}
      title={sample?.name ?? t("view.layouts")} channels={channels} tracks={videoTrackIds} dirty={dirty}
      save={saveCurrent} apply={applyLayout} onReset={resetInner} onUndo={undoReplacement}
      onEntryChanged={(key:string,next?:string)=>setLayout(cur=>cur?.layoutEntry===key?{...cur,layoutEntry:next}:cur)}/>
  ), [pkgKey, project, layout, sample?.name, channels, videoTrackIds, dirty, saveCurrent, applyLayout,
    resetInner, undoReplacement, setLayout, lang, extRevision]);
  const durationNs = t1 - t0;
  const topicsDock = useMemo(() => (
    <TopicsPanel channels={channels} durationNs={durationNs} onOpenChannel={channelId => {
      const ch = channels.find(c => c.id === channelId);
      if (ch) addPanelForChannel(ch);
    }}/>
  ), [channels, durationNs, addPanelForChannel, lang, extRevision]);
  const outerTree = layout?.outerTree;
  const rail = useMemo(() => outerTree && (
    <WindowRail tree={outerTree} toggle={toggleWindow} launch={onShowLaunch} open={openSingleton}
      selection={()=>showDetails(v=>!v)} details={details} detailRef={detailButton}/>
  ), [outerTree, toggleWindow, onShowLaunch, openSingleton, details, lang, extRevision]);
  // ---- 外层磁贴渲染（单例窗口）----
  const renderOuterTile = useCallback((id: string, path: MosaicPath) => {
    if (isWorkspaceId(id) && layout) {
      const currentTree=workspaceTree(layout,id);
      return (
        <DockWindow path={path} title={<><Icon name="layers" size={15}/>{tabTitle(id)}</>} className="xv-mosaic-window xv-mosaic-window--view xv-mosaic-window--workspace" toolbarControls={<>{workspaceActions(id)}<WindowControls keep={!layout.extraWorkspaces}/></>}>
          <div
            style={{ width: "100%", height: "100%", overflow: "hidden" }}
            onPointerDownCapture={onTilePointerDown}
            data-xv-workspace="" data-workspace-id={id} data-active={activeId(layout)===id}
          >
            {!currentTree ?
              <div className="xv-blank-workspace">
                {pkgKey === "mem:blank" && !dataSource ? (
                  <section>
                    <Icon name="folder-open" size={32} />
                    <h2>{t("start.blank")}</h2>
                    <p>{t(desktop ? "start.dropDesktop" : "start.drop")}</p>
                    <div className="xv-blank-actions">
                      <Button icon="folder-open" variant="primary" onClick={onPickFile}>{t("local.open")}</Button>
                      <Button icon="link" onClick={onConnectSource}>{t("start.connect")}</Button>
                      <Button icon="plus" onClick={() => openSingleton(SINGLETON_PANELS)}>{t("start.add")}</Button>
                      <Button icon="layers" onClick={onShowLaunch}>{t("start.browse")}</Button>
                    </div>
                  </section>
                ) : (
                  <section>
                    <h2>{t("start.emptyWorkspace")}</h2>
                    <div className="xv-blank-actions">
                      <Button icon="plus" variant="primary" onClick={() => openSingleton(SINGLETON_PANELS)}>{t("start.add")}</Button>
                      <Button icon="layers" onClick={() => openSingleton(SINGLETON_LAYOUTS)}>{t("view.layouts")}</Button>
                    </div>
                  </section>
                )}
              </div> : layout && (
              <PanelMosaic
                externalDragRef={dockIntentRef}
                renderTile={renderTileInner}
                value={currentTree}
                onChange={tree=>setLayout(cur=>cur?updateWorkspace(cur,id,tree):cur)}
                className="xv-mosaic-theme xv-mosaic--inner"
                renderTabToolbarControls={({ path: tabPath, activeId }) => <>
                  <PanelGuide id={layout.inner.windows[activeId]?.type ?? ""} locale={lang}/>
                  {settingsButton(activeId)}
                  <TabGroupControls path={tabPath} onDetach={path=>detachInnerTab(id,path)} />
                </>}
                renderTabTitle={({ tabKey }) => <span className="xv-tab-title">{tabTitle(tabKey)}</span>}
              />
            )}
          </div>
        </DockWindow>
      );
    }
    if(windowId.test(id)){
      const entry=contributions("windows").find(c=>"ext:"+c.uid===id);
      return <DockWindow path={path} title={<><Icon name={pluginIcon(entry?.icon,entry?.ext)} size={15}/>{tabTitle(id)}</>}
        className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<WindowControls/>}>
        {entry?<SandboxPanel extType={entry.ext+"/"+entry.panel} instance={id}/>:
          <div className="xv-panel-placeholder">{t("ext.sandbox.missing",{type:id.slice(4)})}</div>}
      </DockWindow>;
    }
    if (id === SINGLETON_SETTINGS) {
      return (
        <DockWindow path={path} title={<><Icon name={windowIcons[id]} size={15}/>{t(VIEW_SINGLETONS[id].title)}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<WindowControls />}>
          <Suspense fallback={<div className="xv-panel-placeholder">{t("app.loading")}</div>}><SettingsDrawer
            wallCatalog={wallCatalog}
            instance={settingsFor ? layout?.inner.windows[settingsFor] ?? null : null}
            demoProject={project}
            channels={channels}
            onBindChange={onBindChange}
            onVisibilityChange={onVisibilityChange}
            onSceneChannelsChange={onSceneChannelsChange}
            onSettingChange={onSettingChange}
            onDeselect={() => setSettingsFor(null)}
          /></Suspense>
        </DockWindow>
      );
    }
    if (id === SINGLETON_PANELS) {
      return <DockWindow path={path} title={<><Icon name="grid" size={15}/>{t("menu.panels")}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<WindowControls/>}>
        <PanelDock library={panelLibrary} add={addPanel} openTool={openSingleton} videoFull={videoBound.size>=videoEntries.length}/>
      </DockWindow>;
    }
    if (id === SINGLETON_LAYOUTS) {
      return (
        <DockWindow path={path} title={<><Icon name={windowIcons[id]} size={15}/>{t(VIEW_SINGLETONS[id].title)}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<WindowControls />}>
          {layoutsDock}
        </DockWindow>
      );
    }
    if (id === SINGLETON_VARIABLES) {
      return (
        <DockWindow path={path} title={<><Icon name={windowIcons[id]} size={15}/>{t(VIEW_SINGLETONS[id].title)}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<><PanelGuide id={id} locale={lang}/><WindowControls /></>}>
          <Suspense fallback={<div className="xv-panel-placeholder">{t("app.loading")}</div>}><VariablesPanel vars={vars} onChange={updateVars} /></Suspense>
        </DockWindow>
      );
    }
    if (id === SINGLETON_ANNOTATIONS) {
      return (
        <DockWindow path={path} title={<><Icon name={windowIcons[id]} size={15}/>{t(VIEW_SINGLETONS[id].title)}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<><PanelGuide id={id} locale={lang}/><WindowControls /></>}>
          <Suspense fallback={null}><AnnotationsPanel key={pkgKey} status={saveStatus}
            annotations={annotations}
            startNs={t0}
            timeNs={timeNs}
            pkgUrl={pkgKey}
            onChange={updateAnnotations}
            onSeek={(t) => onSeek?.(t)}
            onAddHere={(note) => addAnnotation(timeNs, note)}
            onAddInterval={(fromNs, toNs, note) => addAnnotation(fromNs, note, undefined, toNs)}
            onExportReport={(options) =>
              void import("./report").then(({downloadReport})=>downloadReport({
                ...options,
                pkgUrl: pkgKey,
                startNs: t0,
                endNs: t1,
                channelCount: channels.length,
                messageCount: loaded?.info.messageCount ?? 0,
                trackCount: loaded?.info.trackCount ?? 0,
                annotations,
                layout,
                generatedAt: new Date().toLocaleString(),
              })).catch(()=>toast(t("app.toolFailed"),"danger"))
            }
          /></Suspense>
        </DockWindow>
      );
    }
    if (id === SINGLETON_TF) {
      return (
        <DockWindow path={path} title={<><Icon name={windowIcons[id]} size={15}/>{t(VIEW_SINGLETONS[id].title)}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<><PanelGuide id={id} locale={lang}/><WindowControls /></>}>
          <Suspense fallback={<div className="xv-panel-placeholder">{t("app.loading")}</div>}><TFWindow ds={dataSource ?? null} channels={channels} timeNs={timeNs} /></Suspense>
        </DockWindow>
      );
    }
    if (id === SINGLETON_BATCH) {
      return (
        <DockWindow path={path} title={<><Icon name={windowIcons[id]} size={15}/>{t(VIEW_SINGLETONS[id].title)}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<WindowControls />}>
          <Suspense fallback={<div className="xv-panel-placeholder">{t("app.loading")}</div>}>
            <BatchConvertPanel onShowGuide={onShowGuide} />
          </Suspense>
        </DockWindow>
      );
    }
    if (id === SINGLETON_DATASOURCE) {
      return (
        <DockWindow path={path} title={<><Icon name={windowIcons[id]} size={15}/>{t(VIEW_SINGLETONS[id].title)}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<><PanelGuide id={id} locale={lang}/><WindowControls /></>}>
          {loaded && (pkgKey !== "mem:blank" || dataSource) ? (
            <Suspense fallback={<div className="xv-panel-placeholder">{t("app.loading")}</div>}><DataSourcePanel loaded={loaded} channels={channels} projectName={projectName}
              location={projectLocation} live={dataSource?.kind === "live"} /></Suspense>
          ) : (
            <div className="xv-panel-placeholder">{t("app.noSource")}</div>
          )}
        </DockWindow>
      );
    }
    if (id === SINGLETON_COMPARE) {
      return (
        <DockWindow path={path} title={<><Icon name={windowIcons[id]} size={15}/>{t(VIEW_SINGLETONS[id].title)}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<><PanelGuide id={id} locale={lang}/><WindowControls /></>}>
          <Suspense fallback={<div className="xv-panel-placeholder">{t("app.loading")}</div>}>
            <ComparePanel partial={compare?.partial} object={linkedObject} onObject={onLinkObject} playing={playing} onSeek={onSeek} offsetMs={compare?.offsetMs} setOffsetMs={compare?.id != null && offsetVersion ? ms => offsetVersion(compare.id!, ms) : undefined}
              /* A 侧给数据源（按块取数时是带兜底的门面）：曲线与图像要等数据取回，直接查原始包会停在「未装载」 */
              pkgA={dataSource ?? pkg}
              pkgB={compare?.pkg ?? null}
              channelsA={channels}
              channelsB={compare?.channels ?? []}
              t0={t0}
              t1={t1}
              timeNs={timeNs}
              labelA="A"
              labelB={compare?.label ?? "B"}
            />
          </Suspense>
        </DockWindow>
      );
    }
    if (id === SINGLETON_SHORTCUTS) {
      return (
        <DockWindow path={path} title={<><Icon name={windowIcons[id]} size={15}/>{t(VIEW_SINGLETONS[id].title)}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<WindowControls />}>
          <Suspense fallback={<div className="xv-panel-placeholder">{t("app.loading")}</div>}><ShortcutsWindow /></Suspense>
        </DockWindow>
      );
    }
    if (id === SINGLETON_EXTENSIONS) {
      return (
        <DockWindow path={path} title={<><Icon name={windowIcons[id]} size={15}/>{t(VIEW_SINGLETONS[id].title)}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<WindowControls />}>
          <Suspense fallback={<div className="xv-panel-placeholder">{t("app.loading")}</div>}>
            <ExtManagerView />
          </Suspense>
        </DockWindow>
      );
    }
    if (id === SINGLETON_TOPICS) {
      return (
        <DockWindow path={path} title={<><Icon name={windowIcons[id]} size={15}/>{t(VIEW_SINGLETONS[id].title)}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<WindowControls />}>
          {topicsDock}
        </DockWindow>
      );
    }
    if (id === SINGLETON_LIVE) {
      return (
        <DockWindow path={path} title={<><Icon name={windowIcons[id]} size={15}/>{t(VIEW_SINGLETONS[id].title)}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<WindowControls />}>
          <div className="xv-live-host" ref={attachLive}/>
        </DockWindow>
      );
    }
    if (id === SINGLETON_TIMELINE) {
      return (
        <DockWindow path={path} title={<><Icon name="timeline" size={15}/>{t("view.timeline")}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<WindowControls />}>
          {timelineContent}
        </DockWindow>
      );
    }
    if (id === SINGLETON_CONFIG) {
      return (
        <DockWindow path={path} title={<><Icon name={windowIcons[id]} size={15}/>{t(VIEW_SINGLETONS[id].title)}</>} className="xv-mosaic-window xv-mosaic-window--view" toolbarControls={<WindowControls />}>
          <Suspense fallback={<div className="xv-panel-placeholder">{t("app.loading")}</div>}>
            <ConfigWindow projectName={projectName} storageKey={pkgKey === "mem:blank" ? undefined : deskKey(pkgKey, layout?.desk)} webgpu={typeof navigator !== "undefined" && !!navigator.gpu} onResetInner={resetInner} />
          </Suspense>
        </DockWindow>
      );
    }
    return <div className="xv-panel-placeholder">{t("win.unknown")} {id}</div>;
    // 依赖必须写全：这里渲染的窗口（时间轴、TF、标注…）拿的都是闭包里的值，
    // 漏一个就只在别的依赖碰巧变化时才更新（曾经漏了播放状态，时间轴的循环区间因此永远不出现）
  }, [linkedObject,
    layout, project, layoutsDock, topicsDock,
    onShowLaunch, onPickFile, onConnectSource, onShowGuide, projectName, projectLocation, desktop,
    generateReview,
    settingsFor,
    channels,
    pkgKey,
    pkg,
    loaded,
    vars,
    updateVars,
    annotations,
    saveStatus, updateAnnotations,
    addAnnotation,
    compare, offsetVersion,
    liveConnectReq,
    liveSink,
    onLiveStatus,
    videoEntries,
    wallCatalog,
    keyframeTimes,
    timeNs,
    t0,
    t1,
    playing,
    onTogglePlay,
    onReplay,
    loop,
    onToggleLoop,
    loopRegion,
    onLoopRegionChange,
    onStep,
    onSeek,
    speed,
    onSpeedChange,
    onVisibilityChange,
    onBindChange,
    onSceneChannelsChange,
    onSettingChange,
    resetInner,
    tabTitle, workspaceActions, videoBound, panelLibrary, addPanel, openSingleton, videoTrackIds, detachInnerTab, setLayout, extRevision,
    renderTileInner,
    onTilePointerDown,
    settingsButton,
    onTopicDrop,
    addPanelForChannel,
    onBindChange,
    bufferedTracks,
    dataSource,
    lang,
    timelineContent,
    // 外层窗格（含时间轴/Topics/快捷键标题栏文案）随语言重渲染
  ]);

  // ---- 命令面板（Ctrl+K）----
  const {recording:capturing,capture}=useTabCapture();
  const commands = useMemo<Command[]>(() => {
    if (!paletteOpen) return [];
    const cmds: Command[] = [];
    for (const { type, extension, label, group, section, keywords } of panelLibrary) {
      if (type) cmds.push({
        id: "panel-" + type,
        label: t("panel.openCmdLabel", { name: label }),
        hint: [t("cmd.hintPanel"), t(categories[group]), section && t(robotSections[section])].filter(Boolean).join(" · "),
        keywords,
        disabled: type === "video" && !videoEntries.some(v => !videoBound.has(v.trackId)),
        run: () => addPanel(type),
      });
      else if (extension) cmds.push({ id: "ext-" + extension, label, keywords,
        hint: t(categories[group]), run: () => addPanel("extension", extension) });
    }
    for (const [id, w] of Object.entries(VIEW_SINGLETONS)) {
      const tool = panelLibrary.find(entry => entry.tool === id);
      cmds.push({ id: "view-" + id, label: t("panel.viewCmdLabel", { name: t(w.title) }),
        hint: id===SINGLETON_LAYOUTS ? "Ctrl+Shift+K" : tool ? t(categories[tool.group]) : t("cmd.hintView"),
        keywords: id===SINGLETON_LAYOUTS ? t("start.quick")+" layouts quick launch" : tool?.keywords,
        run: () => openSingleton(id) });
    }
    cmds.push({
      id: "act-annotate",
      label: t("panel.annotateCmd"),
      hint: t("cmd.hintAnnotate"),
      run: () => {
        addAnnotation(timeNs, "");
        openSingleton(SINGLETON_ANNOTATIONS);
      },
    });
    cmds.push({ id: "act-replay", label: t("panel.replayCmd"), hint: t("cmd.hintPlay"), run: () => onSeek?.(t0) });
    cmds.push({ id: "act-render-monitor", label: monitorTitle, hint: t("shell.tools"),
      keywords: renderWords.zh.title+" "+renderWords.en.title+" gpu webgl webgpu fps webcodecs", run: () => setMonitorOpen(true) });
    cmds.push({
      id: "act-export-png",
      label: t("panel.exportCmd"),
      hint: t("cmd.hintScreenshot"),
      run: () => void capture(false),
    });
    cmds.push({
      id:"act-record-tab",label:t(capturing?"lab.stopTab":"lab.recordTab"),hint:t("panel.exportNote"),
      run:()=>void capture(true),
    });
    cmds.push({id:"act-launch",label:t("start.page"),hint:t("cmd.hintView"),
      keywords:"startup home gallery",run:onShowLaunch});
    cmds.push({id:"act-xvp-guide",label:t("app.quickStartTitle"),hint:t("shell.help"),
      keywords:"xvdata serve convert localhost",run:onShowGuide});
    cmds.push({id:"act-review-layout",label:t("lab.autoReview"),hint:t("cmd.hintLayout"),run:generateReview});
    cmds.push({ id: "act-reset-layout", label: t("panel.resetCmd"), hint: t("cmd.hintLayout"), run: resetInner });
    return cmds;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelLibrary,videoEntries,videoBound,layout,paletteOpen,lang,monitorTitle,addPanel, openSingleton, addAnnotation, timeNs, t0, onSeek, resetInner,generateReview,capturing,capture,onShowLaunch,onShowGuide]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (matchesWorkspaceKey("layouts", e)) {
        e.preventDefault();
        setPaletteOpen(false);
        openSingleton(SINGLETON_LAYOUTS);
      } else if (matchesWorkspaceKey("palette", e)) {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey && !isTypingTarget(e.target)) {
        // W3：撤销 / 重做布局、复制 / 粘贴面板。正在输入时让位（输入框自己的撤销与复制粘贴）
        const key = e.key.toLowerCase();
        if (key === "z") {
          e.preventDefault();
          if (e.shiftKey) redoLayout();
          else undoLayout();
        } else if (key === "y") {
          e.preventDefault();
          redoLayout();
        } else if (key === "c") {
          // 页面上选中了文字：这次复制归文字
          if ((window.getSelection()?.toString() ?? "") !== "") return;
          e.preventDefault();
          copyPanel();
        } else if (key === "v") {
          e.preventDefault();
          pastePanel();
        }
      } else if (e.key === "Escape") {
        setPaletteOpen(false);
      } else if (e.key === ",") {
        // 正在输入（输入框、下拉、内容可编辑）时不抢这个键
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
        e.preventDefault();
        openSingleton(SINGLETON_SETTINGS);
      } else if (e.key === "?") {
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
        e.preventDefault();
        openSingleton(SINGLETON_SHORTCUTS);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openSingleton, undoLayout, redoLayout, copyPanel, pastePanel]);

  // U2：应用栏/状态栏的 portal 槽位（App 渲染槽位 div，DOM 提交后在 effect 里取到）
  const [menusSlot, setMenusSlot] = useState<HTMLElement | null>(null);
  const [searchSlot, setSearchSlot] = useState<HTMLElement | null>(null);
  const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setMenusSlot(document.getElementById("xv-appbar-menus"));
    setSearchSlot(document.getElementById("xv-appbar-search"));
    setStatusSlot(document.getElementById("xv-status-extra"));
  }, []);

  const plugins=usePluginShell(openSingleton,type=>addPanel("extension",type),timeNs);
  if(!layout)return null;
  const prepareRecording = async () => {
    const { prepareOffline, cachedBytes } = await import("./cacheLayer");
    // 目录包：清单、索引、各 pack 各是一个文件；单文件包：尾部门录 + 各个条目
    const lp = loaded;
    const spans = lp
      ? lp.bundleEntries
        ? lp.bundleEntries.map((e) => ({ url: pkgKey, range: [e.offset, e.offset + e.len - 1] as [number, number] }))
        : [`${pkgKey}/manifest.json`, `${pkgKey}/index.bin`, ...lp.packPaths.map((p) => `${pkgKey}/${p}`)].map((url) => ({ url }))
      : [];
    try {
      if (lp?.bundleEntries) await cachedBytes(pkgKey, { headers: { Range: "bytes=-65536" } });
      await prepareOffline(spans);
      try { localStorage.setItem("xv-offline-viewer", "1"); } catch { /* Optional startup hint. */ }
      const { toast } = await import("./ui/Toast");
      toast(t("view.offlineDone"), "ok"); // U8
    } catch (e) {
      const { toast } = await import("./ui/Toast");
      toast(t("view.offlineFailed", { detail: String(e).replace(/^Error: /, "").slice(0, 90) }), "danger"); // U8
    }
  };
  const winAction=(id:string):Action=>({label:t(VIEW_SINGLETONS[id].title),win:id,icon:windowIcons[id],
    run:()=>openSingleton(id),pressed:visibleLeaves(layout.outerTree).includes(id)});
  const extensionUpdates = hasExtensionUpdates();
  const menus:Menu[]=[
    {name:t("shell.edit"),items:[
      {label:t("edit.undo"),edit:"undo",key:"Ctrl Z",icon:"undo",run:undoLayout,disabled:!canUndo},
      {label:t("edit.redo"),edit:"redo",key:"Ctrl Shift Z",icon:"redo",run:redoLayout,disabled:!canRedo},"",
      {label:t("edit.copyPanel"),edit:"copy",key:"Ctrl C",icon:"copy",run:copyPanel,disabled:!settingsFor||!layout.inner.windows[settingsFor]},
      {label:t("edit.pastePanel"),edit:"paste",key:"Ctrl V",icon:"plus",run:pastePanel,disabled:!clipboard},
      {label:t("edit.pasteSettings"),icon:"sliders",run:()=>pasteSettings(false),disabled:inplaceTargets(false).length===0},
      {label:t("edit.batchSettings"),icon:"sliders",run:()=>pasteSettings(true),disabled:inplaceTargets(true).length<2},
    ]},
    {name:t("menu.view"),items:[
      {label:t("shell.new"),icon:"plus",run:()=>addWorkspace(activeId(layout),false)},
      {label:t("shell.duplicate"),icon:"copy",run:()=>addWorkspace(activeId(layout),true)},
      {label:t("view.popoutWorkspace"),icon:"link",run:()=>popOut(false),disabled:!canPopOut},
      {label:t("view.popoutPanel"),icon:"link",run:()=>popOut(true),disabled:!canPopOut||!focusedPanelId(layout)},
      ...(toggleReviewFollow ? [{label:t("view.followReviewClock"),icon:"link" as const,run:toggleReviewFollow,pressed:reviewFollow}] : []),
      {label:t("shell.close"),icon:"close",disabled:!layout.extraWorkspaces,run:()=>setClosing(activeId(layout))},"",
      ...[SINGLETON_TOPICS,SINGLETON_PANELS,SINGLETON_SETTINGS,SINGLETON_LAYOUTS,SINGLETON_TIMELINE].map(id=>({
        ...winAction(id), key:id===SINGLETON_LAYOUTS?workspaceKeyLabel("layouts"):undefined, run:()=>toggleWindow(id),
      })),
      t("shell.tidy"),
      ...(["engineering","focus"] as const).map((mode):Action=>({label:t(mode==="engineering"?"desk.engineer":"desk.focusMode"),mode,icon:mode==="engineering"?"layers":"video",pressed:layout.desk===mode,run:()=>switchDesk(mode)})),
      ...(layout.desk?[{label:t("desk.back"),mode:"original",icon:"restore" as const,run:()=>switchDesk("original")}]:[]),
      {label:t("view.reset"),icon:"restore",run:resetOuter},"",
      {label:t("start.page"),icon:"home",run:onShowLaunch},
      {...winAction(SINGLETON_SHORTCUTS),key:"?"},
    ]},
    {name:t("shell.tools"),items:[
      {label:t("ux.selection"),icon:"info",run:()=>showDetails(v=>!v),pressed:details},
      {label:monitorTitle,icon:"activity",run:()=>setMonitorOpen(v=>!v),pressed:monitorOpen},
      winAction(SINGLETON_CONFIG),
      t("shell.data"),
      winAction(SINGLETON_LIVE),
      winAction(SINGLETON_BATCH),
      {label:t("view.offline"),icon:"download",run:prepareRecording,disabled:!!project||!loaded||pkgKey.startsWith("mem:")},
      {label:t("app.quickStartTitle"),icon:"book-open",run:onShowGuide},
      t("shell.capture"),
      {label:t("panel.exportCmd"),icon:"image",run:()=>void capture(false)},
      {label:t("panel.exportSelected"),icon:"image",disabled:capturing||!canCapturePanel()||!focusedPanelId(layout),run:()=>{
        const id = focusedPanelId(layout);
        const panel = id && document.querySelector<HTMLElement>('[data-panel-id="' + CSS.escape(id) + '"]');
        if (panel) void capture(false, panel);
      }},
      {label:t(capturing?"lab.stopTab":"lab.recordTab"),icon:capturing?"stop":"video",run:()=>void capture(true)},
      "",
      {...winAction(SINGLETON_EXTENSIONS),key:extensionUpdates?t("ext.updates"):undefined},
    ]},
  ];

  plugins.merge(menus);
  return (
    <>
      {/* A live XVP index replaces the package. Its socket must outlive the package providers. */}
      {layout && collectIds(layout.outerTree).has(SINGLETON_LIVE) && createPortal(
          <Suspense fallback={<div className="xv-panel-placeholder">{t("app.loading")}</div>}>
            <LivePanel graph={graph}
              connectReq={liveConnectReq as never}
              onStatus={onLiveStatus}
              liveSink={liveSink}
              onXvpPackage={onXvpPackage}
            />
          </Suspense>
        ,liveHost)}
    <DeviceProvider key={pkgKey} versions={versions} sample={project}><TelemetryProvider project={project} key={project}>
    {closing && <CloseWorkspace name={tabTitle(closing)} cancel={()=>setClosing(undefined)}
      accept={()=>{setLayout(cur=>cur?closeWorkspace(cur,closing):cur);setClosing(undefined);setSettingsFor(null);}}/>}
    {dirty && pendingLayout && <SavePrompt name={dirty} cancel={()=>setPendingLayout(undefined)}
      discard={()=>applyLayout(pendingLayout.layout,pendingLayout.id,true)}
      save={()=>{if(saveCurrent())applyLayout(pendingLayout.layout,pendingLayout.id,true);}}/>}
    <EventContext.Provider value={eventStore}><div className="xv-desk" data-demo-project={project} data-desk={layout.desk ?? "original"} style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" }}>
      {/* U2：菜单 portal 进应用栏槽位；进度与提示 portal 进底部状态栏 */}
      {menusSlot && createPortal(<><ShellMenus menus={menus}/>{plugins.toolbar}</>,menusSlot)}
      {searchSlot && createPortal(<ShellSearch onOpen={()=>setPaletteOpen(true)}/>,searchSlot)}
      {plugins.ui}
      {statusSlot && createPortal(
        <>{plugins.status}
          {extensionUpdates&&<button className="xv-btn" data-plugin-updates="" onClick={()=>openSingleton(SINGLETON_EXTENSIONS)}>{t("ext.updates")}</button>}
          {packLoading && <span style={{ color: "var(--xv-accent-strong)" }}>{t("pack.loading")}</span>}
          {saveStatus && <span role="status" className="xv-annotation-status"><button className="xv-btn" onClick={()=>openSingleton(SINGLETON_ANNOTATIONS)}>{t(("ux."+saveStatus) as import("./i18n").StringKey)}</button></span>}
          <span className="xv-menubar-hint">{t("menu.hint")}</span>
        </>,
        statusSlot,
      )}
      {paletteOpen && <Suspense fallback={null}><CommandPalette source={pkgKey.split(/[?#]/)[0].split("/").pop()??""} channels={channels} openField={openField} open={paletteOpen} commands={[...commands,...plugins.commands]} onClose={() => setPaletteOpen(false)} /></Suspense>}
      {monitorOpen && <Suspense fallback={null}><RenderMonitor onClose={closeMonitor}/></Suspense>}
      <div className="xv-desk-body">
        {rail}
        <div
          className="xv-workspace-surface"
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("text/x-xv-channel") || e.dataTransfer.types.includes("text/x-xv-panel-type")) e.preventDefault();
          }}
          onDrop={onTopicDrop}
        >
          {(extDeps.length > 0 || depsBusy) && (
            <div className="xv-ext-deps" data-ext-deps="" role="status">
              <span className="xv-ext-deps__title">{t("ext.deps.title")}</span>
              {extDeps.map(({ dep, title, permissions }) => (
                <span key={dep.name} className="xv-ext-deps__item">
                  <code>{dep.name}</code>
                  {title ? <span className="xv-ext-deps__dim">{title}</span> : null}
                  {permissions.length > 0 ? (
                    <span className="xv-ext-deps__perms">
                      {t("ext.deps.perms")}
                      {permissions.map((p) => (
                        <code key={p}>{p}</code>
                      ))}
                    </span>
                  ) : null}
                </span>
              ))}
              <Button size="sm" data-ext-deps-install="" disabled={depsBusy} onClick={() => void installDeps()}>
                {depsBusy ? t("ext.deps.installing") : t("ext.deps.install")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setExtDeps([])}>
                {t("ext.deps.skip")}
              </Button>
            </div>
          )}
          {!project&&!scenarioAt(pkgKey)&&dataSource&&<Suspense fallback={null}><Recommend ds={dataSource} channels={channels} at={timeNs} layout={layout} apply={applyLayout}/></Suspense>}
          <div className="xv-workspace-main">
            <PanelMosaic
              renderTile={renderOuterTile}
              value={layout.outerTree}
              fixedHeightIds={[SINGLETON_TIMELINE]}
              revealKey={outerRevealKey}
              onChange={handleOuter}
              className="xv-mosaic-theme xv-mosaic--outer"
              renderTabToolbarControls={({path,activeId:id})=>isWorkspaceId(id)?<>
                {workspaceActions(id)}
                <div className="xv-win-controls">
                  <MaximizePanelButton path={path}/>
                  <Button size="sm" variant="ghost" icon="detach" title={t("win.detach")} aria-label={t("win.detachAria")} onClick={()=>detachOuterTab(path)}/>
                </div>
              </>:<><PanelGuide id={id} locale={lang}/><TabGroupControls path={path} onDetach={detachOuterTab}/></>}
              renderTabTitle={({tabKey})=>{
                const label=tabKey===SINGLETON_LAYOUTS?t("shell.layout"):tabTitle(tabKey);
                return <span className="xv-tab-title" title={label}>
                  <Icon name={isWorkspaceId(tabKey)?"layers":windowIcons[tabKey]??"box"} size={14}/>{label}
                </span>;
              }}
            />
          </div>
        </div>
        {details && <Suspense fallback={<div className="xv-panel-placeholder">{t("app.loading")}</div>}><SelectionDetails key={pkgKey+"-"+settingsFor} object={linkedObject} ds={dataSource} seek={onSeek} channels={channels} win={layout.inner.windows[focusedPanelId(layout)??""]}
          source={projectName || pkgKey} seconds={(timeNs-t0)/1e9} timeNs={timeNs} open={openField}
          mark={(at, note) => addAnnotation(at, note)}
          settings={()=>openSingleton(SINGLETON_SETTINGS)} frames={()=>openSingleton(SINGLETON_TF)}
          close={()=>{showDetails(false);detailButton.current?.focus();}}>
            <TrackLinkControls ds={dataSource} channels={channels} object={linkedObject} onReport={acceptTarget} playing={playing}/>
          </SelectionDetails></Suspense>}
      </div>
    </div></EventContext.Provider>
    </TelemetryProvider></DeviceProvider>
    </>
  );
}

/** 布局依赖数组的依赖键（useMemo 用；数组每次渲染都是新的，按名字串起来） */
function depSigKeys(deps: ExtDependency[] | undefined): string {
  return (deps ?? []).map((d) => `${d.name}@${d.version ?? ""}`).join("|");
}

/** 内层各个窗格此刻在屏幕上的大小：叶子按自己的 id，tab 组按当前激活的 tab；没画出来的不在表里 */
function measureInnerTiles(): Map<string, { w: number; h: number }> {
  const out = new Map<string, { w: number; h: number }>();
  for (const el of document.querySelectorAll<HTMLElement>(".xv-mosaic--inner [data-dock-leaf], .xv-mosaic--inner [data-dock-tabs]")) {
    const id = el.getAttribute("data-dock-leaf") ?? el.querySelector("[data-panel-id]")?.getAttribute("data-panel-id");
    const r = el.getBoundingClientRect();
    if (id && r.width > 0 && r.height > 0) out.set(id, { w: r.width, h: r.height });
  }
  return out;
}
