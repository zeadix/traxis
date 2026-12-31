import {panelSample, WallRecovery} from "./frameTiming";
import {streamChoices,streamUrl as sampleStreamUrl} from "./showcase/stream";
import { scenarioAt,scenarioSpec,scenarios } from "./showcase/projects";
import projectCopy from "./start/projectCopy.json";
import { sampleTime,words as trainingText } from "./showcase/guide";
import { ownCandidate } from "./showcase/session";
import { lazyTool } from "./ui/lazyTool";
import {mcapReadLabel} from "./mcapLabel";
/**
 * traxis Web 播放器（M3 版）：
 * - 输入远程 XVP 目录包 URL（也可从启动页选择合成样例）；
 * - 打开：manifest + index 两次请求（wasm 侧全量索引）；
 * - 播放：时间轴 seek + 多视频轨 GOP 帧解码；
 * - 帧率驱动的 playhead 推进（时间轴 rAF）。
 */
import { useLaunch } from "./start/useLaunch";
import { tutorialRequest, type TutorialRequest } from "./layout/tutorialLinks";
import { bundledSample, useSamples } from "./start/catalog";
import { demoId, initialSeconds } from "./telemetry/projects";
import type { LaunchTarget } from "./start/types";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ExposurePacer, finalExposureNs, stepFrames } from "./timeline/step";
import { Button } from "./ui/Button";
import { Brand } from "./ui/Brand";
import { Icon } from "./ui/Icon";
import { OpenMenu, type SrcKind } from "./header/OpenMenu";
import { ProjectBadge } from "./header/ProjectBadge";
import { displayAddress, projectSource } from "./header/project";
import type { LivePanelStatus } from "./LivePanel";
import { useHeaderMenu } from "./header/useMenu";
import headerWords from "./header/words.json";
import "./header/header.css";
import { loadXvModule, type XvpPackage } from "./wasm";
import {
  DESKTOP_BUNDLE_BASE,
  desktopConvertRecording,
  desktopOpenBundle,
  desktopOpenPackage,
  desktopPickPath,
  desktopProbePath,
  installDesktopBundleResolver,
  installDesktopResolver,
  desktopTakeOpenPath,
  desktopSmokeMark,
  isDesktop,
  onDesktopDrop,
  onDesktopOpenPath,
  type DesktopPathKind,
} from "./tauri-bridge";
import { openXvpDirPackage, openXvpBundle, type LoadedPackage, type PackageInfo } from "./loader";
import { lazyDiag, xvpDataSource, type DataSource } from "./datasource";
import { WindowSeries } from "./seriesValues";
import type { TimeRange } from "./timeline/math";
import { getPlayheadValue, setPlayheadValue, subscribePlayhead } from "./playheadStore";
import { isTimelineCanvas, isTypingTarget } from "./shortcuts";
import { DEFAULT_SKIN, getSkin, getTheme, setSkin, SKINS, subscribeTheme, toggleTheme } from "./theme";
import { ToastHost, toast } from "./ui/Toast";
import {getLocale,setLocale,t,subscribeLang,getLang,languageNames,localWords,type Lang} from "./i18n";
import { disableSparse, enableSparse, isSparseEnabled, coveredSpansForTrack, isVideoPack, sparseWanted } from "./sparsePack";
import {openMcapVersion,openVersion,type Version} from "./versions";
import { setResolver } from "./xfetch";
import { installObjectStoreResolver } from "./objectStore/resolve";
import { openS3Session } from "./objectStore/sigv4";
import { supportsLocalDir, pickLocalDir, dirSourceFromEntry, type LocalDirSource } from "./localDir";
import { installPerfWatch, profRing, replayTiming } from "./perf";
import type { LiveDataSource } from "./liveDataSource";
import type { ExtDataSource } from "./extensions/extDataSource";
import { protocolLog, selectLog } from "./pro/formats/extensions";
import { broadcastToSandboxes,deniedOf, setExtHostBindings, type ExtHostBindings } from "./extensions/host";
import {
  BUNDLED_REGISTRY_URL,refreshUpdates,resetExtensionData,syncResources,contributions,extDataSources,applyExtThemes,
  errorsOf,
  extThemeChanged,
  extThemes,
  fetchBytes,
  fetchRegistry,
  installExt,
  installFromRegistry,
  listInstalled,
  loadInstalledExts,
  openExtDataSource,
  removeExt,
  resolveExtDataSource,
  closeExtSourceSession,
  startLayerPump, stopLayerPump,
  subscribeExt,
} from "./extensions/manager";
import type { McapWindow, McapPosition, ReadProgress } from "./remoteMcap";
import { prepareMcapWindow, McapPrefetch, releaseMcapWorkers, installMemSourceResolver, type PendingWindow } from "./convertClient";
import type { VideoEntry } from "./Workspace";
import "./workspace.css";
import "./workbench.css";
import { createFrameSource, WasmFrameSource, type FrameSource } from "./frame-source";
import { setRangeProgressHook } from "./rangeLoader";
import { sessionFor } from "./replaySession";
import { playbackGate, type GateSnapshot } from "./playbackGate";
import { currentNetFault, errorText, probeRangeSupport, requestRetryAll, subscribeNetFault, type NetFault } from "./netError";
import { netErrorPresentation } from "./netErrorText";
import { NetErrorBox } from "./ui/NetErrorBox";
import { isKeyframesOnly, KEYFRAME_ONLY_SPEED, setKeyframesOnly } from "./videoMode";

/** 默认打开的数据包：仓库里的合成样例（apps/web/public/samples/drive，30 秒，4 路相机 + 3D 场景 + 曲线）。
 *  没有任何真实数据，随构建产物分发。e2e 用 ?pkg= 显式指定各自的包，不依赖这个默认值。 */
const DEFAULT_PKG_URL = "/samples/drive";

/** F1：最近打开（localStorage，最多 5 条，新的在前）。 */
interface RecentItem {
  local?: boolean;
  url: string;
  name: string;
  ts: number;
}
function readRecent(): RecentItem[] {
  try {
    const raw = localStorage.getItem("xv-recent");
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((r): r is RecentItem => r && typeof r.name === "string" && typeof r.url === "string"
      && (r.local || !r.url.startsWith("mem:"))).slice(0,5);
  } catch {
    return [];
  }
}
function pushRecent(url: string, file?: File): void {
  if(url.includes("/v1/files/")) return;
  try {
    const name = file?.name ?? (url.startsWith("local:") ? url.slice(6) : url.split(/[\\/]/).filter(Boolean).pop() ?? url);
    const list = readRecent().filter((r) => r.url !== url);
    list.unshift({ url, name, ts: Date.now(), local: !!file });
    localStorage.setItem("xv-recent", JSON.stringify(list.slice(0, 5)));
  } catch {
    /* 隐私模式等：忽略 */
  }
}

const generateStreamCommand = "python3 -B tests/synth/gen_stream.py --missing";

// Gallery visitors do not need the dock or its panels. Start fetching them
// alongside the chosen recording so the first frame needn't wait for a second round trip.
const loadWorkspace = async () => (await import("./Workspace")).Workspace;
const Workspace = lazyTool("Workspace",loadWorkspace);
// After an explicit offline save, load the viewer while the launch page still
// has connectivity. Never open a recording or request its bytes here.
try {
  if (localStorage.getItem("xv-offline-viewer") === "1") {
    void Promise.all([loadWorkspace(), loadXvModule(), import("./pro/RecommendationPanel")])
      .catch(() => {}); // Normal opening retries and reports any loading error.
  }
} catch { /* Storage may be unavailable in embedded viewers. */ }
const McapNavigation = lazyTool("McapNavigation", async () => (await import("./McapNavigation")).McapNavigation);
const QuickStart = lazyTool("QuickStart", async () => (await import("./QuickStart")).QuickStart, props => props.onClose());
const DeviceCenter=lazy(()=>import("./DeviceCenter"));
const VersionCenter=lazy(()=>import("./VersionCenter"));
/**
 * 这个源按不按块取数：默认开（?sparse=0 关闭），只对远程包——本地目录 / 桌面 / 内存源读文件
 * 不走网络，整包更快。地址可能是输入框里的相对路径：按解析后的协议判断。
 */
const sparseFor = (fetchUrl: string): boolean =>
  sparseWanted() && (/^https?:$/.test(new URL(fetchUrl, window.location.href).protocol) || fetchUrl.startsWith("s3://"));

interface Channel {
  id: number;
  topic: string;
  encoding: string;
  trackId: number;
  count?: number;
  kind: string;
  schemaName?: string;
  recommendedPanel?: string;
  /** json 通道的数值字段路径（转换期预计算；旧 manifest 无此字段） */
  paths?: string[];
}

// Slow decoders can change the pending camera list several times within
// one frame. Keep that subscription local so it never redraws Workspace.
function GateStatus({videoEntries}: {videoEntries: VideoEntry[]}) {
  const [gate, setGate] = useState<GateSnapshot | null>(null);
  useEffect(() => playbackGate.subscribe(setGate), []);
  if (gate?.holding) {
    return <span className="xv-statusbar__buffer" role="status">
      {t("status.buffering")}{" "}
      <b>{gate.waiting.map(id => videoEntries.find(v => v.trackId === id)?.label ?? id).join(" / ")}</b>
    </span>;
  }
  return gate?.slow ? <span className="xv-statusbar__slow" role="status">
    {t("status.slowNetwork")}
  </span> : null;
}

const LaunchPage = lazy(() => import("./start/LaunchPage"));
const ReviewClock = lazy(() => import("./ReviewClock"));

// Shared links without a source historically referred to the bundled drive.
function initialPkgUrl(): string {
  const params = new URLSearchParams(window.location.search);
  return params.get("pkg")?.trim() ||
    (!params.has("sample") && !isDesktop() && ["desk","layout","t"].some(key => params.has(key)) ? DEFAULT_PKG_URL : "");
}

installPerfWatch(true);
function fileSource(file:File){
  if(/\.(mcap|bag|xvp)$/i.test(file.name)||protocolLog.test(file.name))return;
  const owner=contributions("fileHandlers").find(c=>file.name.toLowerCase().endsWith(c.suffix!));
  return owner&&extDataSources().find(s=>s.ext===owner.ext&&s.id===owner.source);
}
(window as unknown as { __xvProfRing?: () => unknown }).__xvProfRing = () =>
  profRing().slice(-80).map((s) => ({ name: s.name, ms: +s.ms.toFixed(1) }));

export function App() {
  const [pkgUrl, setPkgUrl] = useState(initialPkgUrl);
  const [inputUrl, setInputUrl] = useState(initialPkgUrl);
  const [reviewLink, setReviewLink] = useState<{ session: string; leader: boolean; recording?: object } | null>(() => {
    const query = new URLSearchParams(location.search);
    const session = query.get("clock");
    return query.get("view") === "detached" && session && /^[0-9a-f-]{36}$/.test(session)
      ? { session, leader: false } : null;
  });
  const [reviewFollow, setReviewFollow] = useState(true);
  const leaveReview = useCallback(() => {
    if (reviewLink && !reviewLink.leader) setReviewFollow(false);
  }, [reviewLink]);
  // Gallery cards show the published example. Recent entries resume the user's
  // workspace. Re-selecting the same source should not reload its data.
  const [sampleStart, setSampleStart] = useState<{url:string; mode:"sample"|"recent"; serial:number; tutorial?:TutorialRequest}>();
  useEffect(() => {
    if (sampleStart && sampleStart.url !== pkgUrl) setSampleStart(undefined);
  }, [pkgUrl, sampleStart]);
  const [sampleLink]=useState(()=>{
    const params=new URLSearchParams(window.location.search);
    const id=params.get("sample")?.trim();
    return !pkgUrl&&id?{id,level:streamChoices().find(key=>key===params.get("level")),revision:params.get("rev"), tutorial:tutorialRequest(params)}:null;
  });
  const jumpToSample = useRef<{url:string;seconds:number}|null>(null);
  const tutorialTarget = useRef<string | null>(null);
  const launch = useLaunch(!pkgUrl && !sampleLink && !isDesktop());
  const [aboutOpen, setAboutOpen] = useState(false);
  const {show:showLaunch,close:closeLaunch,desktopReady}=launch;
  // Direct files and in-memory demos must work without contacting the gallery.
  const catalog=useSamples(launch.page || !!(sampleLink && !demoId("/samples/"+sampleLink.id) && !scenarios.some(id=>id===sampleLink.id)));
  const [frameSource, setFrameSource] = useState<FrameSource | null>(null);
  /** D2：当前帧源引用（换包时 dispose 旧 worker） */
  const frameSourceRef = useRef<FrameSource | null>(null);
  const [loaded, setLoaded] = useState<(LoadedPackage & {workspaceUrl?:string}) | null>(null);
  /** D1：统一数据源（回放 = xvp；接口为多源对比/实时预留） */
  const [dataSource, setDataSource] = useState<DataSource | null>(null);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [error, setError] = useState("");
  /** W2：这次失败的「重试」动作（重新打开刚才的地址）；没有可重试的动作就不给按钮 */
  const retryRef = useRef<(() => void) | null>(null);
  const fail = useCallback((e: unknown, retry?: () => void) => {
    retryRef.current = retry ?? null;
    const message = errorText(e);
    setError(message);
    // 冒烟验收的观测点（发行流水线设了 XV_SMOKE_RESULT 才有动作）
    if (isDesktop()) void desktopSmokeMark(JSON.stringify({ event: "error", message }));
  }, []);
  /** W2：当前包所在的服务器不认字节区间（只能整包下载），状态栏提示 */
  const [rangeUnsupported, setRangeUnsupported] = useState(false);
  /** W2：有视频面板取数失败、放弃了自动重试——状态栏写明原因，给一个全局的重试 */
  const [netFault, setNetFault] = useState<NetFault | null>(() => currentNetFault());
  useEffect(() => subscribeNetFault(() => setNetFault(currentNetFault())), []);
  const [loading, setLoading] = useState(false);
  const [deviceBusy, setDeviceBusy] = useState(false);
  const [playheadNs, setPlayheadNs] = useState(0);
  /** 权威当前时间（播放循环每帧写）；seek 时作为续播起点 */
  const curRef = useRef(0);
  /** seek 信号：非 null 表示"从该位置续播"，由播放循环在下一帧消费 */
  const seekRef = useRef<number | null>(null);
  const [playing, setPlaying] = useState(false);
  /** 数据源的最近一次取值（发布时刻时取它的预热入口；播放循环的闭包拿不到最新的 state） */
  const dataSourceRef = useRef<DataSource | null>(null);
  dataSourceRef.current = dataSource;
  /** 是否在播放（发布逻辑在异步回调里读，闭包里的 state 是旧的） */
  const playingRef = useRef(false);
  playingRef.current = playing;
  const publishSeq = useRef(0);
  const publishedSeq = useRef(0);
  /**
   * 发布新时刻给面板。按块懒加载时先备齐该时刻已登记查询的数据（最多等 waitMs）再发布——面板查询
   * 不会因为数据还在路上而失败。等待期间若有更新的发布，这次作废；超时的：播放中照常发布（除非已有
   * 更新的发布落地，保证画面不冻结），暂停时只发最新的一次。waitMs = 0：立即发布，并作废还在等待的旧发布。
   */
  const publishTime = useCallback((
    t: number, waitMs = dataSourceRef.current?.preparedImage ? 2500 : 120,
    syncVideo?: (time: number) => void,
  ) => {
    const seq = ++publishSeq.current;
    const prewarm = waitMs > 0 ? dataSourceRef.current?.prewarm : undefined;
    const commit = () => {
      publishedSeq.current = seq;
      syncVideo?.(t);
      setPlayheadNs(t);
    };
    if (!prewarm) {
      commit();
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const go = (forced: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // 超时：播放中还没有更新的发布落地就发布（否则每次提交都被下一次顶掉，画面冻结）；
      //       暂停时没有连续提交，只发最新的一次——拖动时间轴时旧时刻不会把游标拽回去。
      // 正常等到：仍是最新的一次才发布
      if (forced ? publishedSeq.current < seq && (playingRef.current || seq === publishSeq.current) : seq === publishSeq.current) {
        commit();
      }
    };
    timer = setTimeout(() => go(true), waitMs);
    prewarm(t).then(
      () => go(false),
      () => go(false),
    );
  }, []);
  const [speed, setSpeed] = useState(1);
  // C14 多包对比：第二个包（URL + 已加载实例）
  const [compareUrl, setCompareUrl] = useState("");
  const [compareStart, setCompareStart] = useState(0);
  const [compareBusy, setCompareBusy] = useState(false);
  const compareJob = useRef<AbortController | null>(null);
  const comparePicker = useRef<HTMLInputElement>(null);
  useEffect(() => () => compareJob.current?.abort(), []);
  const compareMcap = /\.mcap(?:[?#]|$)/i.test(compareUrl.trim());
  const [versions,setVersions]=useState<Version[]>([]);
  const comparePkg=versions[0];
  const versionRef=useRef(versions);
  versionRef.current=versions;
  useEffect(()=>()=>versionRef.current.forEach(v=>v.dispose()),[]);
  const offsetVersion=useCallback((id:number,offsetMs:number)=>{
    setVersions(list=>list.map(v=>v.id===id?{...v,offsetMs}:v));
  },[]);
  const [compareError, setCompareError] = useState("");
  // 数据源类型 + 实时连接（顶栏入口；订阅/发布管理在"实时连接"单例）
  // 皮肤与明暗独立切换，共享画布刷新订阅。卸载扩展时也从同一来源读取回退皮肤。
  const theme = useSyncExternalStore(subscribeTheme, getTheme);
  const skin = useSyncExternalStore(subscribeTheme, getSkin);
  // H7：语言状态——切换时整树重渲染（t() 在渲染期读取）
  const [lang, setLangState] = useState<Lang>(getLang);
  useEffect(()=>subscribeLang(l=>{
    setLangState(l); setExtEpoch(v=>v+1);
    broadcastToSandboxes("locale",getLocale());
  }),[]);
  const [srcKind, setSrcKind] = useState<SrcKind>("xvp");
  const [liveUrl, setLiveUrl] = useState("ws://localhost:9090");
  const [liveReq, setLiveReq] = useState<{ url: string; protocol: string; seq: number } | null>(null);
  // K3：实时数据源（连接激活时替换工作台 dataSource，消息进面板）
  const openSeqRef = useRef(0);
  const updateRestore = useRef<{url:string;seconds:number}|null>(null);
  /** 当前包地址（openPackage 里要看一眼状态有没有变：没变就没有 effect 替它接着加载） */
  const pkgUrlRef = useRef(pkgUrl);
  pkgUrlRef.current = pkgUrl;
  const previewLayout = useRef<{key:string; json:string} | null>(null);
  const currentLayoutJson = () => previewLayout.current?.key === pkgUrlRef.current
    ? previewLayout.current.json : localStorage.getItem(`xv-layout:${pkgUrlRef.current}`);
  const liveDsRef = useRef<LiveDataSource | null>(null);
  const liveGeneration=useRef(0);
  const beforeLive=useRef<{ds:DataSource|null;channels:Channel[];time:number}|null>(null);
  const liveChannelsTickRef = useRef(0);
  const liveChannelsTimer=useRef(0);
  useEffect(()=>()=>window.clearTimeout(liveChannelsTimer.current),[]);
  const liveSink = {
    onConnected: (ds: LiveDataSource) => {
      const generation=++liveGeneration.current;
      void (async () => {
        try {
          const mod = await loadXvModule();
          if(generation!==liveGeneration.current) return;
          beforeLive.current ??= {ds:dataSourceRef.current,channels,time:getPlayheadValue()};
          liveChannelsTickRef.current=0;
          setError("");
          setPlaying(true);
          const empty = mod.XvpPackage.new_live?.();
          if (empty) ds.setWasm(empty);
          liveDsRef.current = ds;
          (window as unknown as { __xvLiveDs?: unknown }).__xvLiveDs = ds;
          setDataSource(ds as unknown as DataSource);
          setChannels([]);
        } catch {
          /* wasm 未就绪 */
        }
      })();
    },
    onDisconnected: () => {
      ++liveGeneration.current;
      liveDsRef.current=null;
      delete (window as {__xvLiveDs?:unknown}).__xvLiveDs;
      const prior=beforeLive.current;
      if(!prior) return;
      beforeLive.current=null;
      setPlaying(false);
      setDataSource(prior.ds);
      setChannels(prior.channels);
      publishTime(prior.time,0);
    },
    ingest: (topic: string, type: string, encoding: string, schemaName: string, schema: string | undefined, msg: unknown, sourceNs?: number) => {
      const ds = liveDsRef.current;
      if (!ds) return;
      try {
        ds.ingest(topic, type, encoding, schemaName, schema, msg, sourceNs);
      } catch (e) {
        console.error("[live-ds] ingest 失败：", String(e).slice(0, 120), topic);
        return;
      }
      // Keep a trailing update so a single latched message is discoverable.
      const now = Date.now();
      const refresh=()=>{
        liveChannelsTimer.current=0;
        if(liveDsRef.current!==ds)return;
        liveChannelsTickRef.current=Date.now();
        setChannels(JSON.parse(ds.channels_json()) as Channel[]);
      };
      const delay=liveChannelsTickRef.current+500-now;
      if(delay<=0){
        window.clearTimeout(liveChannelsTimer.current);
        refresh();
      } else if(!liveChannelsTimer.current){
        liveChannelsTimer.current=window.setTimeout(refresh,delay);
      }
    },
  };
  const {page:menu, show:showMenu} = useHeaderMenu();
  const header = localWords(headerWords[lang]);
  const [liveStatus, setLiveStatus] = useState<LivePanelStatus | null>(null);
  // X4.2：XVP/1 流的累计包 → 工作台数据源（面板用同一套查询面；每次更新换门面让查询重跑）
  const onXvpPackage = useCallback(
    (raw: unknown, url: string) => {
      const pkg = raw as XvpPackage;
      try {
        const channelsJson = JSON.parse(pkg.channels_json()) as Channel[];
        if (channelsJson.length === 0) return;
        const trackCount = pkg.track_count();
        const info: PackageInfo = {
          url,
          trackCount,
          channelCount: pkg.channel_count(),
          messageCount: pkg.message_count(),
          startNs: pkg.start_time_ns(),
          endNs: pkg.end_time_ns(),
          videoTracks: (JSON.parse(pkg.tracks_json()) as { id: number; kind: string; frames: number; bitrate: number }[])
            .filter((t) => t.kind === "video" || t.kind === "image")
            .map((t) => ({ id: t.id, frames: t.frames, bitrate: t.bitrate })),
        };
        // 帧源还是上一个包的：XVP 流没有视频轨，清掉（Plot 的 worker 协作路径跟着失效，
        // 查询走主线程的实时包——否则查的是旧包的块）
        frameSourceRef.current?.dispose?.();
        frameSourceRef.current = null;
        setFrameSource(null);
        lastHitsRef.current = "";
        const facade = Object.create(pkg) as DataSource;
        facade.kind = "xvp";
        facade.info = info;
        facade.packPaths = JSON.parse(pkg.pack_paths_json()) as string[];
        facade.baseUrl = url;
        setLoaded({ pkg, info, packPaths: facade.packPaths });
        (window as unknown as { __xvPkg?: unknown }).__xvPkg = pkg;
        setDataSource(facade);
        setChannels(channelsJson);
        // Only committed data blocks trigger this callback. Follow the live
        // edge even when segment rollover restarts the recorder clock.
        const latest = info.endNs;
        if (!Number.isFinite(latest) || latest < info.startNs) return;
        curRef.current = latest;
        setPlayheadValue(latest);
        publishTime(latest, 0);
      } catch {
        /* 索引还没到可查询的程度：下一条通知再来 */
      }
    },
    [publishTime],
  );
  const liveSeq = useRef(0);
  const [loopOn, setLoopOn] = useState(true);
  /** 循环区间（时间轴上框选的 A/B）：null 表示整段循环 */
  const [loopRegion, setLoopRegion] = useState<TimeRange | null>(null);
  const speedRef = useRef(1);
  const loopRef = useRef(true);
  const loopRegionRef = useRef<TimeRange | null>(null);
  speedRef.current = speed;
  loopRef.current = loopOn;
  loopRegionRef.current = loopRegion;
  const [frameState, setFrameState] = useState<Record<number, number>>({});
  const lastHitsRef = useRef("");
  // A window change has a separate lifetime from the displayed package.
  // Keep the previous resolver alive until the replacement is ready.
  const handoff = useRef<AbortController | null>(null);
  const xvpList = useRef<import("./xvpSequence").XvpSequence|null>(null);
  const [lookahead] = useState(() => new McapPrefetch());
  const resumeClock = useRef<{ window: McapWindow; at: number } | null>(null);
  const [changingWindow, setChangingWindow] = useState(false);
  const cancelHandoff = useCallback(() => {
    lookahead.clear();
    resumeClock.current = null;
    handoff.current?.abort();
    handoff.current = null;
    setChangingWindow(false);
  }, [lookahead]);
  // React commits ancillary panels at 5–10 Hz. Freezing their last frame
  // index would rewind video to an older GOP when switching to paused mode.
  const pauseAt = useCallback((ns = getPlayheadValue()) => {
    // During a global drag the timeline may already be previewing the
    // target. Cancelling a pending page must keep the last resident time.
    if (handoff.current) ns = curRef.current;
    cancelHandoff();
    const ds = dataSourceRef.current;
    if (ds?.kind === "xvp") {
      const hits = ds.seek_video(ns);
      lastHitsRef.current = hits;
      setFrameState(JSON.parse(hits) as Record<number, number>);
    }
    curRef.current = ns;
    setPlayheadValue(ns);
    publishTime(ns, ds?.preparedImage ? undefined : 0);
    setPlaying(false);
  }, [publishTime, cancelHandoff]);
  const togglePlayback = useCallback(() => {
    if (!dataSourceRef.current && !liveDsRef.current) return;
    leaveReview();
    if (playingRef.current) pauseAt();
    else setPlaying(true);
  }, [leaveReview, pauseAt]);
  /** E6：稀疏模式下各视频轨的已缓冲时间段（1Hz 采样，时间轴画覆盖条） */
  const [bufferedTracks, setBufferedTracks] = useState<{ startNs: number; endNs: number }[][]>([]);
  const [recent, setRecent] = useState<RecentItem[]>(readRecent);
  const [localLoading, setLocalLoading] = useState("");
  const sourceInputRef = useRef<HTMLInputElement | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const recordingId = useRef(0);
  const recording = useRef<{key:string; file:File; notice?:string; ordinal?:boolean} | null>(null);
  const dictionaries = useRef(new WeakMap<File,File>());
  // Keep File references only in this page. The persisted list has no paths,
  // file contents or reusable permissions.
  const recentFiles = useRef(new Map<string,File>());
  const [progress,setProgress] = useState<{phase:Parameters<ReadProgress>[0];bytes:number;total?:number} | null>(null);
  const openRecording = useCallback((file:File) => {
    if (!/\.(mcap|bag|xvp)$/i.test(file.name) && !protocolLog.test(file.name)&&!fileSource(file)) {
      closeLaunch();
      fail(new Error(t("local.unsupported")));
      return;
    }
    const prefix = protocolLog.test(file.name)||fileSource(file) ? "mem:local/protocol/"+Date.now().toString(36)+"-" : "mem:local/";
    const key = prefix + ++recordingId.current;
    closeLaunch();
    recording.current = {key,file};
    setPlaying(false);
    setSrcKind("xvp");
    setInputUrl("");
    setPkgUrl(key);
  },[fail,closeLaunch]);
  const openFiles = useCallback((files:File[])=>{
    if(files.length===1&&fileSource(files[0]))return openRecording(files[0]);
    const selected=selectLog(files);
    if (!selected) {
      closeLaunch();
      toast(t("local.pair"),"danger");
      return;
    }
    if (selected.dictionary) dictionaries.current.set(selected.file,selected.dictionary);
    openRecording(selected.file);
  },[openRecording,closeLaunch]);
  const chooseRecording = useCallback(() => {
    if (isDesktop()) void desktopPickPath("file").then(path => {
      if (path) { closeLaunch(); setSrcKind("xvp"); setInputUrl(path); setPkgUrl(path); }
    }).catch(e => { closeLaunch(); fail(e); });
    else fileInput.current?.click();
  },[closeLaunch,fail]);
  /** 步进长度：第一条视频轨的帧间隔中位数（B6 全局 ←/→ 用，与时间轴画布上的一致） */

  // 打包预取：视频轨所在 pack 先加载
  const clearIndex=useRef<(()=>void)|null>(null);
  const sourceAbort=useRef<AbortController|null>(null);
  const directory = useRef<LocalDirSource | null>(null);
  const directoryTicket = useRef(0);
  const [windowInfo,setWindowInfo]=useState<McapWindow|null>(null);
  useEffect(() => () => {
    ++directoryTicket.current;
    lookahead.clear();
    handoff.current?.abort();
    sourceAbort.current?.abort();
    clearIndex.current?.();
  },[lookahead]);
  const closeRemote = useCallback(() => {
    cancelHandoff();
    sourceAbort.current?.abort();
    clearIndex.current?.();
    recording.current = null;
    setProgress(null);
    setWindowInfo(null);
    setLoading(false);
  }, [cancelHandoff]);
  const openPackage = useCallback(async (
    requested: string, position?: McapPosition, pending?: PendingWindow,
    advance?: { ns: number; at: number },
  ) => {
    if (!pending) {lookahead.clear();closeExtSourceSession();}
    resumeClock.current = null;
    const demoSequence=requested==="/samples/sequence";
    let file = recording.current?.key === requested ? recording.current.file : undefined;
    const isSequence=file ? /\.xvp$/i.test(file.name) :
      /\.xvseq(?:$|[?#])/i.test(requested) && /^(?:https?:|\/)/i.test(requested);
    const controller = pending?.controller ?? new AbortController();
    const openSeq = ++openSeqRef.current;
    handoff.current?.abort();
    handoff.current = position ? controller : null;
    setChangingWindow(!!position && !pending?.complete);
    setError("");
    retryRef.current = null;
    let remote: McapWindow | null = null;
    // A tutorial's timestamp belongs to that sample alone.
    const link = new URLSearchParams(location.search);
    if (!position) void loadWorkspace().catch(()=>{}); // The mounted lazy tool owns failure and retry.
    const jump=jumpToSample.current;
    jumpToSample.current=null;
    const timeParam = jump && jump.url===requested ? String(jump.seconds) : (file && !demoSequence) || (sampleLink && requested !== tutorialTarget.current) ||
      (link.has("clipEnd") && link.get("pkg") !== requested) ? null : link.get("t");
    tutorialTarget.current = null;
    const restore = updateRestore.current;
    updateRestore.current = null;
    const deepLink = restore?.url === requested ? restore.seconds : demoSequence ? sampleTime(timeParam,30,8) : Number(timeParam) || 0;
    if (!position) {
      ++directoryTicket.current;
      if (directory.current?.baseUrl !== requested) directory.current = null;
      closeLaunch();
      setPlaying(false);
      sourceAbort.current?.abort();
      clearIndex.current?.();
      sourceAbort.current = controller;
      if (!file) recording.current = null;
      setProgress(file ? {phase:"index",bytes:0} : null);
      ++liveSeq.current;
      ++liveGeneration.current;
      liveDsRef.current = null;
      beforeLive.current = null;
      setWindowInfo(null);
      seekRef.current = null;
      setLiveReq(null);
      setLiveStatus(null);
      setLoading(true);
      setRangeUnsupported(false);
      setLoaded(null);
      setDataSource(null);
      setLoopRegion(null);
    }
    // X1.4：地址先问扩展数据源（`<id>:<...>` 直接认；其它的逐个 probe）。认了就由它供数，不走包加载。
    try {
      // Built-in signal projects have a reserved, exact URL. They never probe
      // remote files, clear a user's layouts or accept extension publishers.
      if (demoSequence && !file) {
        const {labSequence}=await import("./showcase/labs/sequence");
        if (controller.signal.aborted || openSeq !== openSeqRef.current) return;
        file=labSequence();
        recording.current={key:requested,file};
      }
      const demo = !file && !position ? demoId(requested) : undefined;
      const scenario=!file && !position ? scenarioAt(requested) : undefined;
      const log = file && !position && protocolLog.test(file.name) ? file : undefined;
      if (demo || log || (scenario && scenario!=="streaming")) {
        let candidate:Version|undefined;
        let ds:DataSource;
        if (log) {
          const { openLog, notices }=await import("./pro/formats/open");
          controller.signal.throwIfAborted();
          setProgress({phase:"read",bytes:0});
          const source=await openLog(requested,log,dictionaries.current.get(log),controller.signal,
            phase=>setProgress({phase,bytes:log.size}));
          if (controller.signal.aborted || openSeq !== openSeqRef.current || recording.current?.key!==requested) return;
          ds=source.ds;
          const messages=notices(source.report);
          recording.current.notice=messages.join(" ");
          recording.current.ordinal=source.report.clock==="sequence";
          messages.forEach(message=>toast(message));
        } else if (scenario) {
          const {openScenario}=await import("./showcase/open");
          controller.signal.throwIfAborted();
          const session=await openScenario(scenario,requested,controller.signal);
          ds=session.ds;
          candidate=session.compare;
        } else {
          const { createTelemetrySource } = await import("./telemetry/source");
          controller.signal.throwIfAborted();
          ds = await createTelemetrySource(requested, controller.signal);
        }
        if (controller.signal.aborted || openSeq !== openSeqRef.current) return;
        const next = JSON.parse(ds.channels_json()) as Channel[];
        const seconds = demo ? initialSeconds(demo,timeParam) : scenario ?
          sampleTime(timeParam,scenarioSpec(scenario).duration,scenarioSpec(scenario).initial) : 0;
        const time = ds.start_time_ns() + Math.round(seconds*1e9);
        if (ds.prewarm) {
          await ds.prewarm(time);
          if (controller.signal.aborted || openSeq !== openSeqRef.current) return;
        }
        if (candidate) {
          const id=candidate.id;
          const paired=ownCandidate(candidate,controller.signal,()=>setVersions(list=>list.filter(v=>v.id!==id)));
          if (paired) setVersions(list=>[paired,...list]);
        }
        closeExtSourceSession();
        extSourceRef.current = null;
        frameSourceRef.current?.dispose?.();
        frameSourceRef.current = null;
        setFrameSource(null);
        setFrameState({});
        lastHitsRef.current = "";
        setBufferedTracks([]);
        setResolver(null);
        disableSparse();
        setLoaded({pkg:ds, info:ds.info, packPaths:ds.packPaths});
        (window as unknown as { __xvPkg?: unknown }).__xvPkg = ds;
        setDataSource(ds);
        setChannels(next);
        curRef.current = time;
        setPlayheadValue(time);
        publishTime(time, 0);
        if (log) recentFiles.current.set(requested,log);
        pushRecent(requested,log);
        const history = readRecent();
        for (const key of recentFiles.current.keys()) {
          if (!history.some(r=>r.local && r.url===key)) recentFiles.current.delete(key);
        }
        setRecent(history);
        setInputUrl(log ? "" : requested);
        setProgress(null);
        setLoading(false);
        return;
      }
      const extEntry = position||isSequence?null:file?fileSource(file):await resolveExtDataSource(requested);
      if (controller.signal.aborted) return;
      if (extEntry) {
        const [mod, { ExtDataSource }] = await Promise.all([loadXvModule(), import("./extensions/extDataSource")]);
        if(controller.signal.aborted||openSeq!==openSeqRef.current)return;
        const ds = new ExtDataSource(requested);
        const empty = mod.XvpPackage.new_live?.();
        if (empty) ds.setWasm(empty);
        closeExtSourceSession();
        // publish / finish 的钩子经 extSourceRef：必须在 open 之前就位（扩展 open 的过程中就在推消息）
        extSourceRef.current = ds;
        await openExtDataSource(extEntry, requested, {
          publish: (m) => {
            if (extSourceRef.current !== ds || controller.signal.aborted || openSeq !== openSeqRef.current) return false;
            const accepted = ds.ingest(m);
            if (!accepted && ds.rejectedCount === 1) toast(t("ext.rejected"), "danger");
            return accepted;
          },
          finish: () => {
            if (extSourceRef.current === ds) ds.finish();
          },
        },file);
        if (openSeq !== openSeqRef.current || controller.signal.aborted) return;
        // Global frame offsets are stable only after the source is sealed.
        if (ds.track_count() && !ds.isFinished) { closeExtSourceSession(); throw Error(t("ext.seal")); }
        frameSourceRef.current?.dispose?.();
        setBufferedTracks([]);
        setResolver(null);
        disableSparse();
        const facade = ds as unknown as XvpPackage;
        const info: PackageInfo = {
          url: requested, trackCount: ds.track_count(), channelCount: ds.channel_count(),
          messageCount: ds.message_count(), startNs: ds.start_time_ns(),
          endNs: Math.max(ds.end_time_ns(), ds.start_time_ns() + 1),
          videoTracks: ds.videoTracks(),
        };
        Object.assign(ds, {info, packPaths: []});
        const frames = info.trackCount ? new WasmFrameSource(facade) : null;
        frameSourceRef.current = frames;
        setFrameSource(frames);
        lastHitsRef.current = ds.seek_video(info.startNs);
        setFrameState(JSON.parse(lastHitsRef.current));
        setLoaded({ pkg: facade, info, packPaths: [] });
        (window as unknown as { __xvPkg?: unknown }).__xvPkg = facade;
        setDataSource(ds as unknown as DataSource);
        setChannels(JSON.parse(ds.channels_json()) as Channel[]);
        const t0 = info.startNs;
        curRef.current = t0;
        setPlayheadValue(t0);
        publishTime(t0, 0);
        if(file)recentFiles.current.set(requested,file);
        pushRecent(requested,file);
        setRecent(readRecent());
        setInputUrl(file?"":requested);
        setLoading(false);
        return;
      }
    } catch (e) {
      if (controller.signal.aborted) return;
      // 扩展认了地址但打开失败：不再退回包路径（同样的地址到包逻辑也是失败），直接报
      fail(e, () => void openPackage(requested));
      setProgress(null);
      setLoading(false);
      return;
    }
    // 没有任何数据源扩展认领的自定义 scheme（ulog:/csv:/…，多半是扩展还没装/没就绪）不进包
    // 路径：包加载只会拿它拼 <url>/manifest.json 去 fetch——未注册 scheme 的请求必败，在 CSP
    // 下还会记一条 connect-src 违规。scheme 至少两个字符：Windows 盘符（C:）不算。
    const unknown = /^([a-zA-Z][a-zA-Z0-9+.-]{1,}):/.exec(requested);
    if (unknown && !/^(https?|s3|mem|local|blob|data|file|ws|wss)$/i.test(unknown[1])) {
      fail(new Error(t("app.openUnknownScheme", { scheme: unknown[1] })), () => void openPackage(requested));
      setLoading(false);
      return;
    }
    let url = requested;
    let converted: Awaited<ReturnType<typeof prepareMcapWindow>> | undefined;
    /** 桌面上打开的是什么：单文件包走 E5 的条目读，其余走目录包 */
    let desktopKind: DesktopPathKind | null = null;
    try {
      if (!file && !isSequence && isDesktop() && !/^(?:https?|s3):/i.test(url) && !bundledSample(url)) {
        // R5：桌面先问这个路径是什么。录制先原生抽成按源内容和转换设置隔离的缓存包。
        // 转出来的目录包由 pkgUrl 那个 effect 去开——这里不接着往下走，免得同一个包加载两遍；
        // 状态里已经是它了（没有 effect 会来接手）才自己往下开
        const probe = await desktopProbePath(url);
        if (probe.kind === "recording") {
          setLocalLoading(t("app.convertingRecording"));
          try {
            url = (await desktopConvertRecording(url)).output;
          } finally {
            setLocalLoading("");
          }
        }
        desktopKind = probe.kind === "recording" ? "dir-package" : probe.kind;
      }
      // V2：s3:// 地址走对象存储 resolver（SigV4 签名直连；匿名桶由普通 fetch 兜底）。
      if (url.startsWith("s3://")) {
        url = openS3Session(url);
        installObjectStoreResolver();
      }
      // pkgKey 与数据源同步（否则 Workspace 懒加载会用旧地址的 URL 给新源拉包）
      if (controller.signal.aborted || openSeq !== openSeqRef.current) return;
      setPkgUrl(url);
      if (desktopKind === "dir-package" && url !== requested && url !== pkgUrlRef.current) return;
      // G1：桌面模式走同一套加载管线——取数层把 local:desktop/* 路由到原生区间读，
      // Workspace/面板与 Web 完全一致；帧源强制主线程（Worker 无 invoke）
      let fetchUrl = url;
      let sequencePage:Awaited<ReturnType<import("./xvpSequence").XvpSequence["openPage"]>>|undefined;
      if (isSequence) {
        if (!position || !xvpList.current) {
          const {XvpSequence}=await import("./xvpSequence");
          controller.signal.throwIfAborted();
          const xs=await XvpSequence.open(file??url,controller.signal);
          if(controller.signal.aborted){xs.dispose();return;}
          xvpList.current=xs;
          clearIndex.current=()=>{xs.dispose();xvpList.current=null;};
        }
        const xs=xvpList.current;
        sequencePage=await xs.openPage(position??{seconds:deepLink??0},controller.signal);
        fetchUrl=sequencePage.loaded.info.url;
        remote=xs.count>1?sequencePage.info:null;
      } else if (desktopKind === "dir-package") {
        // 先让壳登记这个目录（之后的包内读取只认登记过的路径）
        await desktopOpenPackage(url);
        installDesktopResolver(url);
        fetchUrl = "local:desktop";
      } else if (desktopKind === "bundle") {
        const size = await desktopOpenBundle(url);
        installDesktopBundleResolver(url, size);
        fetchUrl = `${DESKTOP_BUNDLE_BASE}/${encodeURIComponent(url.split(/[\\]/).pop() ?? "package.xvp")}`;
      } else if (desktopKind !== null) {
        throw new Error(t(desktopKind === "dir" ? "app.openNotPackage" : "app.openUnsupported"));
      } else if (url.startsWith("s3://")) {
        // V2：对象存储直连——resolver 已在前面装过，勿清（fetchUrl 即原地址）
        fetchUrl = url;
      } else if (file || (/\.mcap(?:[?#]|$)/i.test(url) && /^(https?:|\/)/i.test(url))) {
        const {clearMcapIndex}=await import("./remoteMcap");
        controller.signal.throwIfAborted();
        clearIndex.current=() => { clearMcapIndex(); releaseMcapWorkers(); };
        const report:ReadProgress = (phase,bytes,total) => {
          if (!controller.signal.aborted) setProgress({phase,bytes,total});
        };
        converted = (await pending?.ready) ??
          await prepareMcapWindow(file ?? url, position ?? {seconds: deepLink}, controller.signal, false, file && !position ? report : undefined);
        controller.signal.throwIfAborted();
        fetchUrl = converted.base;
        remote = converted.info;
      } else if (url.startsWith("local:")) {
        if (directory.current?.baseUrl !== url) throw new Error(t("local.reselect"));
        directory.current.activate();
      } else if (url.startsWith("mem:")) {
        throw new Error(t("local.reselect"));
      } else {
        setResolver(null);
      }
      controller.signal.throwIfAborted();
      const module = loadXvModule();
      // A .xvp URL may name a directory. Probe only those URLs before
      // fetching directory metadata, never issue both forms in parallel.
      const probeBundle = desktopKind === "bundle" ||
        (desktopKind === null && !url.startsWith("local:") && fetchUrl.endsWith(".xvp"));
      let loadedPkg: LoadedPackage;
      if (sequencePage) {
        loadedPkg=sequencePage.loaded;
      } else if (converted) {
        const mod = await module;
        controller.signal.throwIfAborted();
        loadedPkg = converted.open(mod.XvpPackage);
      } else if (probeBundle) {
        loadedPkg = await openXvpBundle(fetchUrl, module, controller.signal) ??
          await openXvpDirPackage(fetchUrl, (await module).XvpPackage, controller.signal);
      } else {
        loadedPkg = await openXvpDirPackage(fetchUrl, module.then(m => m.XvpPackage), controller.signal);
      }
      if(controller.signal.aborted)return;
      // UI, annotations, keyboard navigation and embed APIs share the file
      // clock. The WASM package itself still covers just the resident data.
      if (remote) {
        const previous = dataSourceRef.current;
        if (!sequencePage && advance && previous?.kind === "xvp" && previous.baseUrl === fetchUrl) {
          loadedPkg.pkg.continue_mcap?.(previous, remote.fromNs);
        }
        loadedPkg.info.startNs = remote.originNs;
        loadedPkg.info.endNs = remote.endNs;
        if (remote.counts.size) loadedPkg.info.messageCount = [...remote.counts.values()].reduce((a,b) => a+b,0);
      }
      // 按需加载（C13）：不再全量预取——由 Workspace 按当前布局绑定的面板通道
      // 计算所需 pack（pack_paths_for_channels），关闭的面板对应的轨道完全不下载
      // 按块取数（稀疏）：远程包默认开——视频按 GOP 取页（内存有界），普通消息轨不再整包下载，
      // 查询读到哪一块取哪一块（目录包 / 单文件包都支持）。本地目录 / 桌面 / 内存源整包装载。
      const sparse = sequencePage?sparseWanted():sparseFor(fetchUrl);
      if (sparse) enableSparse();
      else disableSparse();
      if (sparse && typeof loadedPkg.pkg.set_block_lazy === "function") loadedPkg.pkg.set_block_lazy(true);
      // 单文件包把索引字节与条目表一并带上（帧 worker 初始化要用）
      const fs = await createFrameSource(loadedPkg.pkg, fetchUrl, loadedPkg.info, loadedPkg, sparse);
      if(controller.signal.aborted){fs.dispose?.();return;}
        if (converted || sequencePage) {
          if (converted) {
            converted.activate();
            installMemSourceResolver(setResolver);
          }
          if (position) {
            sourceAbort.current?.abort();
            sourceAbort.current = controller;
            handoff.current = null;
            seekRef.current = null;
          }
        }
        frameSourceRef.current?.dispose?.();
        frameSourceRef.current = fs;
        fs.setKeyframesOnly?.(isKeyframesOnly()); // 换了帧源：当前的取帧模式跟上
        fs.setSpeed?.(speedRef.current); // 换了帧源：预取窗口按当前倍速算
        setFrameSource(fs);
        // 按块懒加载的数据源每通知一次重查就换一个门面对象（见 datasource.ts）
        const makeDataSource = () =>
          xvpDataSource(
            loadedPkg.pkg,
            fetchUrl,
            loadedPkg.packPaths,
            loadedPkg.info,
            (path) => import("./loader").then((m) => m.ensurePack(loadedPkg, fetchUrl, path)),
            loadedPkg.pkg.block_lazy === true
              ? { lazy: true, onNudge: () => setDataSource((cur) => (cur && !liveDsRef.current && openSeq===openSeqRef.current ? makeDataSource() : cur)) }
              : {},
          );
        const nextSource = makeDataSource();
        if (remote) {
          const prior = dataSourceRef.current;
          // File handles and a previously observed robot description belong to
          // this open recording. Reopening even the same path starts fresh.
          nextSource.recordingIdentity = position && (sequencePage || prior?.baseUrl === fetchUrl)
            ? prior?.recordingIdentity ?? {} : {};
          nextSource.continuousWindow = !!advance && (!!sequencePage || prior?.baseUrl === fetchUrl);
          nextSource.windowSeries = new WindowSeries(nextSource.continuousWindow ? prior?.windowSeries : undefined);
        }
        setDataSource(nextSource);
        // E1 诊断：稀疏模式下暴露 pack 常驻内存（e2e 量测用）
        {
          (window as unknown as { __xvPkg?: unknown }).__xvPkg = loadedPkg.pkg;
          (window as unknown as { __xvWorkerRpc?: (op: string, payload?: unknown) => Promise<unknown> }).__xvWorkerRpc = (op, payload) =>
            frameSourceRef.current?.workerRpc?.(op, payload) ?? Promise.reject(new Error("no worker frame source"));
          (window as unknown as { __xvPackStats?: () => unknown }).__xvPackStats = async () => {
            // 主线程包的常驻：视频在 worker 时这里是普通消息轨的（按块懒加载的量测）
            const mainStats = () => {
              const packs = loadedPkg.packPaths.map((p) => {
                const resident = loadedPkg.pkg.pack_resident_bytes(p);
                const info = JSON.parse(loadedPkg.pkg.sparse_pack_info(p)) as { totalLen: number };
                // 未装载的 pack 两种都不是（稀疏 = 已声明按页取；稠密 = 整包在内存）
                const loaded = loadedPkg.pkg.has_pack(p);
                return { path: p, resident, loaded, sparse: info.totalLen > 0, total: info.totalLen || resident, video: isVideoPack(p) };
              });
              const sparse = packs.filter((p) => p.sparse);
              const dense = packs.filter((p) => p.loaded && !p.sparse);
              const videoSparse = sparse.filter((p) => p.video);
              return {
                packs,
                // 稀疏 pack 的常驻/总长；视频页与按块取回的页分开记
                resident: sparse.reduce((a, b) => a + b.resident, 0),
                total: sparse.reduce((a, b) => a + b.total, 0),
                videoResident: videoSparse.reduce((a, b) => a + b.resident, 0),
                videoTotal: videoSparse.reduce((a, b) => a + b.total, 0),
                blockResident: sparse.reduce((a, b) => a + (b.video ? 0 : b.resident), 0),
                denseBytes: dense.reduce((a, b) => a + b.resident, 0),
                budget: JSON.parse(loadedPkg.pkg.sparse_budget_stats() as string),
                lazy: lazyDiag(loadedPkg.pkg),
              };
            };
            const wfs = frameSourceRef.current;
            if (wfs?.workerRpc) return { ...((await wfs.workerRpc("pack_stats")) as object), main: mainStats() };
            return mainStats();
          };
        }
      const openedChannels = JSON.parse(loadedPkg.pkg.channels_json()) as Channel[];
      if (file || remote) {
        for (const c of openedChannels) {
          if (remote) {
            c.schemaName = remote.schemas.get(c.id) || c.schemaName;
            c.count = remote.counts.get(c.id);
          }
          if (/CompressedVideo$/.test(c.schemaName ?? "") && /^(protobuf|cdr)$/.test(c.encoding))
            c.recommendedPanel = "image";
        }
      }
      if (remote) openedChannels.sort((a,b) => a.id - b.id);
      if (nextSource.continuousWindow) {
        setChannels(old => {
          const previous = new Map(old.map(c => [c.id, c]));
          return openedChannels.map(c => {
            const last = previous.get(c.id);
            if (!last || c.trackId !== -1) return c;
            // Keep the field picker and panel bindings stable on idle topics.
            // Track IDs and range summaries always describe the resident page.
            return {...c, paths:last.paths, recommendedPanel:last.recommendedPanel};
          });
        });
      } else setChannels(openedChannels);
      // 冒烟验收的观测点：安装包真能打开包（发行流水线设了 XV_SMOKE_RESULT 才有动作）
      if (isDesktop()) {
        void desktopSmokeMark(
          JSON.stringify({
            event: "open",
            url,
            channels: openedChannels.length,
            videoTracks: loadedPkg.info.videoTracks.length,
            bundle: !!loadedPkg.bundleEntries,
          }),
        );
      }
      // J3 深链：?t=<秒>（相对包起点）打开即定位；越界忽略
      let t0ns = remote?.fromNs ?? loadedPkg.info.startNs;
      if (advance && remote && playingRef.current) {
        // Preserve fractional progress across a normal playback handoff.
        // A seek, manual page change or replay starts a new clock instead.
        t0ns = Math.max(t0ns, Math.min(advance.ns, remote.nextNs, remote.endNs));
        // Carry normal frame time through a ready handoff. Only discard
        // actual buffering time, never time spent mounting the next view.
        resumeClock.current = { window: remote, at: Math.max(advance.at, performance.now() - 50) };
      }
      const tp = position ? ("seconds" in position ? position.seconds : undefined) : deepLink;
      if (tp !== undefined && Number.isFinite(tp) && tp >= 0) {
        const target = (remote?.originNs ?? loadedPkg.info.startNs) + Math.round(tp * 1e9);
        if (target <= loadedPkg.info.endNs) t0ns = Math.max(t0ns, target);
      }
      curRef.current = t0ns;
      setPlayheadValue(t0ns);
      publishTime(t0ns, 0);
      // 打开即 seek：驱动视频首帧解码（显示画面而非"等待首帧"）
      const hitsRaw0 = loadedPkg.pkg.seek_video(t0ns);
      lastHitsRef.current = hitsRaw0;
      const hits0 = JSON.parse(hitsRaw0) as {
        [k: string]: number;
      };
      setFrameState(hits0);
      if (openSeq !== openSeqRef.current) return; // 已被更新的打开取代
      // Keep the committed package and its resolver together during the next open.
      const workspaceUrl=demoSequence?requested:sequencePage?.key ?? (remote || file ? loadedPkg.info.url : url);
      setLoaded({...loadedPkg, workspaceUrl});
      setWindowInfo(remote);
      if (position) return; // Paging is not another user open.
      if (file && !demoSequence) {
        recentFiles.current.set(workspaceUrl,file);
        pushRecent(workspaceUrl,file);
      } else if (!remote || !url.includes("?")) pushRecent(url);
      const history = readRecent();
      for (const key of recentFiles.current.keys()) {
        if (!history.some(r => r.local && r.url === key)) recentFiles.current.delete(key);
      }
      setRecent(history);
      // W2：服务器不认字节区间时按块取数只能退回整包下载——状态栏提示怎么办。探针不走缓存、
      // 读不到（本地源、桌面端）就当没事
      if (!remote && /^https?:/.test(url)) {
        if (loadedPkg.rangeSupported !== undefined) setRangeUnsupported(!loadedPkg.rangeSupported);
        else void probeRangeSupport(loadedPkg.bundleEntries ? url : `${url}/index.bin`).then((ok) => {
          if (openSeq === openSeqRef.current) setRangeUnsupported(ok === false);
        });
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        if (file || position) setPlaying(false);
        fail(e, () => void openPackage(requested,position));
      }
    } finally {
      if (handoff.current === controller) handoff.current = null;
      if (!controller.signal.aborted) {
        setChangingWindow(false);
        setLoading(false);
        setProgress(null);
      }
    }
  }, [fail, lookahead, closeLaunch, sampleLink]);

  useEffect(() => {
    if (pkgUrl) void openPackage(pkgUrl);
  }, [pkgUrl, openPackage]);

  /** 样例、历史记录和本地服务共用的地址入口。 */
  const openUrl = useCallback(
    (url: string) => {
      setSrcKind("xvp");
      setInputUrl(url);
      setPkgUrl(url);
    },
    [],
  );

  // An explicit source always wins, including a file selected while the catalog was in flight.
  const pendingSample=useRef(sampleLink);
  useEffect(()=>{
    const request=pendingSample.current;
    if(!request || (catalog.status==="loading" && !scenarios.some(id=>id===request.id) && !catalog.samples.some(s=>s.telemetry===request.id)))return;
    pendingSample.current=null;
    if(pkgUrl||openSeqRef.current||liveDsRef.current||launch.page)return;
    const entry=catalog.samples.find(s=>s.id===request.id&&(!request.revision||s.revision===request.revision));
    if(entry){
      const url=entry.id==="streaming" && request.level ? sampleStreamUrl(request.level) : entry.url;
      tutorialTarget.current = url;
      if(request.tutorial || scenarioAt(entry.url)) {
        setSampleStart({url,mode:"sample",serial:1,tutorial:request.tutorial});
      }
      openUrl(url);
    }
    else fail(new Error(t("samples.unavailable")));
  },[catalog.samples,catalog.status,openUrl,fail,pkgUrl,launch.page]);

  const [guideOpen, setGuideOpen] = useState(false);
  const showGuide = useCallback(() => setGuideOpen(true), []);
  const openLiveAddress = useCallback(() => {
    closeLaunch();
    if (srcKind === "xvp") setSrcKind("rosbridge");
    showMenu("address");
  }, [closeLaunch, srcKind, showMenu]);

  const launchUrl = useCallback((url:string) => {
    closeLaunch();
    if (pkgUrl === url && loaded && loaded.info.url !== "mem:blank" && !liveDsRef.current) return;
    openUrl(url);
    if (pkgUrl === url) void openPackage(url);
  }, [closeLaunch, loaded, openPackage, openUrl, pkgUrl]);

  // A dismissed or skipped launcher and a failed first open share one empty workspace.
  // An incoming desktop file or sample link gets priority over creating the empty package.
  const [waitingForDesktop, setWaitingForDesktop] = useState(isDesktop);
  const [blankFailed, setBlankFailed] = useState(false);
  useEffect(() => {
    if (loaded || launch.page || loading || progress || waitingForDesktop || blankFailed ||
        (!error && (pkgUrl || pendingSample.current))) return;
    const seq = openSeqRef.current;
    let cancelled = false;
    void loadXvModule().then(mod => {
      if (cancelled || seq !== openSeqRef.current || liveDsRef.current) return;
      const pkg = mod.XvpPackage.new_live?.();
      if (!pkg) throw new Error(t("live.unavailable"));
      const info = {url:"mem:blank", trackCount:0, channelCount:0, messageCount:0,
        startNs:0, endNs:0, videoTracks:[]};
      frameSourceRef.current?.dispose?.();
      frameSourceRef.current = null;
      setPlaying(false);
      setFrameSource(null);
      setDataSource(null);
      setChannels([]);
      setLoaded({pkg,info,packPaths:[]});
      publishTime(0,0);
    }).catch(e => {
      if (cancelled || seq !== openSeqRef.current) return;
      setBlankFailed(true);
      fail(e, () => { setError(""); setBlankFailed(false); });
    });
    return () => { cancelled = true; };
  }, [loaded, launch.page, loading, progress, waitingForDesktop, blankFailed, error, pkgUrl, fail, publishTime]);

  const cancelRecording = () => {
    closeLaunch();
    ++openSeqRef.current;
    closeRemote();
    setPlaying(false);
    setPkgUrl("");
    setError("");
    setResolver(null);
    frameSourceRef.current?.dispose?.();
    frameSourceRef.current = null;
    setFrameSource(null);
  };

  // 关键帧刻度：各视频轨的 GOP 关键帧 pts。帧表是全包统一的一张，
  // frame_pts / frame_is_keyframe 用的是全包下标——每条轨要从自己的起始下标开始数
  const keyframeTimes = useMemo(() => {
    if (!loaded) return [];
    const out: number[] = [];
    for (const t of loaded.info.videoTracks) {
      const first = loaded.pkg.frame_first(t.id);
      const n = loaded.pkg.frame_count(t.id);
      for (let i = first; i < first + n; i++) {
        if (loaded.pkg.frame_is_keyframe(i)) {
          out.push(loaded.pkg.frame_pts(i));
        }
      }
    }
    return out;
  }, [loaded]);

  // W6：第一条视频轨的帧时间表（纳秒，升序）。步进按它对齐——每按一次落在相邻那一帧的时间戳上，
  // 不再按「帧间隔的中位数」等步长走（抖动大的录制里会停在同一帧上、或一次跨两帧）
  const frameTimes = useMemo(() => {
    const track = loaded?.info.videoTracks[0];
    if (!loaded || !track) return null;
    const first = loaded.pkg.frame_first(track.id);
    const n = loaded.pkg.frame_count(track.id);
    if (n <= 0) return null;
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(Math.round(loaded.pkg.frame_pts(first + i)));
    return out;
  }, [loaded]);
  const frameTimesRef = useRef<number[] | null>(null);
  frameTimesRef.current = frameTimes;

  // 没有视频轨（没有帧表可对齐）时的步长：100ms。有视频轨时步进走帧表，这个值不再用
  const stepNs = useMemo(() => {
    const fallback = 1e8;
    const track = loaded?.info.videoTracks[0];
    if (!loaded || !track) return fallback;
    const first = loaded.pkg.frame_first(track.id);
    const n = Math.min(loaded.pkg.frame_count(track.id), 60);
    const gaps: number[] = [];
    for (let i = 1; i < n; i++) {
      const d = loaded.pkg.frame_pts(first + i) - loaded.pkg.frame_pts(first + i - 1);
      if (d > 0) gaps.push(d);
    }
    if (!gaps.length) return fallback;
    gaps.sort((a, b) => a - b);
    return gaps[gaps.length >> 1];
  }, [loaded]);

  // G2：文件关联——双击 .xvp / .mcap / .bag / .db3 启动时路径由壳记着，启动后来取；应用已经开着时
  // 再双击（macOS），壳发 xv-open-path 事件、再取一次。这里只改 pkgUrl：加载统一由它那个 effect 发起
  useEffect(() => {
    if (!isDesktop()) return;
    // 冒烟验收的观测点：页面起来了（发行流水线设了 XV_SMOKE_RESULT 才有动作）
    void desktopSmokeMark(JSON.stringify({ event: "started" }));
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void desktopTakeOpenPath()
      .then((p) => {
        if (disposed || pkgUrlRef.current) return;
        if (p) setPkgUrl(p);
        else if(!sampleLink) desktopReady();
      })
      .catch(() => {
        if (!disposed && !pkgUrlRef.current && !sampleLink) desktopReady();
      }).finally(() => { if (!disposed) setWaitingForDesktop(false); });
    void onDesktopOpenPath(() => {
      void desktopTakeOpenPath()
        .then((p) => {
          if (p && !disposed) setPkgUrl(p);
        })
        .catch(() => {
          /* 同上 */
        });
    })
      .then((u) => {
        if (disposed) u();
        else unlisten = u;
      })
      .catch(() => {
        /* 监听不上（能力没配）：只影响「开着时再双击 */
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [desktopReady]);

  // A picked directory uses the normal package loader, including manifest metadata
  // for matching. A cancelled or superseded picker must not replace its resolver.
  const openLocalDir = useCallback(async (entry?: Promise<unknown>) => {
    const ticket = ++directoryTicket.current;
    try {
      const src = entry ? await dirSourceFromEntry(await entry) : await pickLocalDir();
      if (!src || ticket !== directoryTicket.current) return;
      directory.current = src;
      closeLaunch();
      openUrl(src.baseUrl);
      if (pkgUrlRef.current === src.baseUrl) void openPackage(src.baseUrl);
    } catch (e) {
      if (ticket !== directoryTicket.current) return;
      closeLaunch();
      fail(e);
    }
  }, [closeLaunch, fail, openPackage, openUrl]);

  // R5：桌面拖入——Tauri 接管了文件拖放，路径从它的事件来（网页的 drop 事件里没有文件）。
  // 目录包 / 单文件包 / 录制都交给 openPackage 分流；一次拖进多个就开第一个
  useEffect(() => {
    if (!isDesktop()) return;
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void onDesktopDrop((paths) => {
      const path = paths[0];
      if (disposed || !path) return;
      closeLaunch();
      openUrl(path);
      if (pkgUrlRef.current === path) void openPackage(path);
    })
      .then((u) => {
        if (disposed) u();
        else unlisten = u;
      })
      .catch(() => {
        /* 监听不上（能力没配）：拖入没反应，「打开文件」按钮不受影响 */
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [closeLaunch,openPackage,openUrl]);

  // 浏览器拖放支持录制文件和 XVP 目录，单文件包通过地址或桌面端打开。
  // 桌面上不挂：文件拖放由上面 Tauri 的事件管
  useEffect(() => {
    if (isDesktop()) return;
    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
    };
    const onDrop = async (e: DragEvent) => {
      e.preventDefault();
      const items = e.dataTransfer?.items;
      if (!items) return;
      // Capture every dropped File before yielding; a DBC is paired with one CAN log.
      const files=Array.from(e.dataTransfer?.files ?? []);
      if (files.some(f=>f.size>0 && (/\.xvp$/i.test(f.name)||files.length>1 && /\.mcap$/i.test(f.name)) || fileSource(f)||protocolLog.test(f.name) || /\.dbc$/i.test(f.name))) {
        openFiles(files);
        return;
      }
      const fileItem = Array.from(items).find((it) => it.kind === "file");
      if (fileItem) {
        const f = fileItem.getAsFile();
        if (f && /\.(mcap|bag)$/i.test(f.name)) {
          openRecording(f);
          return;
        }
      }
      // Request the handle during the drop event, before yielding to the browser.
      const item = fileItem as (DataTransferItem & {getAsFileSystemHandle?: () => Promise<unknown>}) | undefined;
      if (item?.getAsFileSystemHandle) {
        await openLocalDir(item.getAsFileSystemHandle());
      }
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [openRecording,openFiles,openLocalDir]);
  useEffect(() => {
    const api = window as Window & {__xvOpenConvertedFile?: (name:string, bytes:Uint8Array) => void};
    api.__xvOpenConvertedFile = (name, bytes) => openRecording(new File([bytes.slice()], name));
    return () => { delete api.__xvOpenConvertedFile; };
  }, [openRecording]);
  // E6 缓冲前沿：稀疏模式下每秒采样各视频轨已装载 GOP 的时间段（时间轴画覆盖条）
  useEffect(() => {
    if (!isSparseEnabled() || !loaded) return;
    const update = async () => {
      const fs = frameSourceRef.current;
      setBufferedTracks(
        await Promise.all(
          loaded.info.videoTracks.map(async (vt) => {
            // D2：视频包在 worker 时读 worker 的覆盖状态；主线程实现回退读主 pkg
            if (fs?.coveredSpans) return fs.coveredSpans(vt.id);
            return coveredSpansForTrack(loaded.pkg, vt.id);
          }),
        ),
      );
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [loaded]);

  // 主线程取数的进度直接报给闸门，worker 里的进度由帧源转报。
  useEffect(() => {
    setRangeProgressHook(() => playbackGate.noteBytes());
    return () => setRangeProgressHook(null);
  }, []);

  // N5：倍速高于 4× 时视频面板只取关键帧（预取也只预取关键帧）；暂停时逐帧精确定位。
  // N4：预取窗口按媒体时间算（4 秒 × 倍速，夹在 4–20 秒）
  useEffect(() => {
    const on = playing && speed > KEYFRAME_ONLY_SPEED;
    setKeyframesOnly(on);
    frameSourceRef.current?.setKeyframesOnly?.(on);
    frameSourceRef.current?.setSpeed?.(speed);
  }, [playing, speed]);

  // Video follows the display clock. Reduce only ancillary refreshes during sustained long frames.
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (!playing) {lookahead.clear(); xvpList.current?.cancel();}
    if (!playing || !loaded || changingWindow || dataSource?.kind==="live") return;
    playbackGate.reset(); // 开始播放：闸门从头记（暂停期间的等帧不算）
    const start = loaded.info.startNs;
    const end = loaded.info.endNs;
    const resume = resumeClock.current;
    resumeClock.current = null;
    let last = resume && resume.window === windowInfo ? resume.at : performance.now();
    let cur = playheadNs;
    let raf = 0;
    let lastCommit = 0;
    const period = dataSource?.samplePeriodNs;
    const pacer = new ExposurePacer();
    const tail = !period && !windowInfo && loaded.info.videoTracks.length >= 6
      ? finalExposureNs(frameTimesRef.current, end) : 0;
    let lastSample = -1;
    let slowTicks = 0;
    let lastSlow = last;
    let constrained = false;
    const recovery = new WallRecovery();
    let primedStart: number | undefined;
    // Publish the video hits in the same React batch as the accepted playhead.
    // A late prewarm must never access a package after this clock was stopped.
    let active = true;
    const syncVideo = (time: number) => {
      if (!active || !playingRef.current || !loaded.info.videoTracks.length) return;
      const raw = loaded.pkg.seek_video(time);
      if (raw === lastHitsRef.current) return;
      lastHitsRef.current = raw;
      setFrameState(JSON.parse(raw) as Record<number, number>);
    };
    setReduced(false);
    const tick = (now: number) => {
      let dtMs = now - last;
      last = now;
      // 播放中被 seek：立即从新位置续播（否则闭包里的 cur 会把游标拽回原处）
      if (seekRef.current !== null) {
        cur = seekRef.current;
        playbackGate.clearLoop();
        seekRef.current = null;
        dtMs = 0;
      }
      // 播放头闸门：有视频面板在等帧（等了超过宽限时间），这一拍不推进——画面跟上再走。
      // 播放中拖动时播放头停在目标点，直到目标帧出画；倍速高于 4× 不介入（时间轴不漂移）
      const elapsed = playbackGate.elapsed(speedRef.current, now - dtMs, now);
      if (elapsed < dtMs) replayTiming?.("gate", dtMs - elapsed);
      else if (elapsed > dtMs && dtMs > 0) replayTiming?.("decoderRecovery", elapsed - dtMs);
      // For synchronized local exposures, keep a slow decode from being
      // superseded on every tick. A seek still takes precedence immediately.
      const grouped = period && dataSourceRef.current?.preparedImage && speedRef.current <= 1;
      const waiting = grouped && publishedSeq.current < publishSeq.current;
      const previousNs = cur;
      if (!waiting) cur += elapsed * speedRef.current * 1e6;
      // 循环的边界：时间轴上框选了区间就是区间两端，否则是整段
      const region = loopRegionRef.current;
      const loopA = region?.a ?? start;
      // Keep user-selected A/B ranges exact. Only a whole-recording
      // loop has a display interval after the final indexed exposure.
      const loopB = region?.b ?? (loopRef.current ? end + tail : end);
      // The end of a decoding window is not a playback boundary. Even
      // during an A/B loop, keep advancing until the global B time.
      const more = windowInfo && windowInfo.next < windowInfo.total && windowInfo.nextNs <= loopB;
      const boundary = more ? windowInfo.nextNs : loopB;
      const source = frameSourceRef.current;
      const frames = frameTimesRef.current;
      if (frames && source && !period && !windowInfo && speedRef.current === 1 &&
          dtMs > 0 && elapsed === dtMs && loaded.info.videoTracks.length >= 6) {
        const session = sessionFor(source);
        cur = pacer.advance(frames, previousNs, cur, boundary, session.alignedPtsNs, session.waitingForSibling);
      } else pacer.reset();
      // Warm the first GOP once near the boundary after a quality switch.
      if (loopRef.current && !windowInfo && source?.warmVideo && speedRef.current <= 1 &&
          loopB - loopA > 2e9 && cur >= loopB - 2e9 && cur < loopB) {
        if (primedStart !== loopA) {
          primedStart = loopA;
          sessionFor(source).warmLoop(source, () => JSON.parse(loaded.pkg.seek_video(loopA)));
        }
      } else primedStart = undefined;
      const next = windowInfo && more ? windowInfo.next :
        windowInfo && loopRef.current && loopA === start && windowInfo.first > 0 ? 0 : null;
      const nearEnd = boundary - cur <= Math.min(4, 2 * speedRef.current) * 1e9;
      if(windowInfo?.xvp) {
        if (!nearEnd || next===null) xvpList.current?.cancel();
        else if(cur<boundary) xvpList.current?.prime(next);
      } else if (!nearEnd || next === null) lookahead.clear();
      else if (cur < boundary) lookahead.prime(recording.current?.key === pkgUrl ? recording.current.file : pkgUrl, next, loopB);
      if (cur >= boundary && !windowInfo && loopRef.current && speedRef.current <= 1 &&
          playbackGate.deferLoop(now, elapsed, speedRef.current)) {
        replayTiming?.("gate", elapsed);
        cur = previousNs;
        raf = requestAnimationFrame(tick);
        return;
      }
      const wrapped = cur >= boundary;
      if (wrapped) {
        if (next !== null) {
          void openPackage(pkgUrl, { index: next }, lookahead.take(next),
            more ? { ns: Math.min(cur, loopB), at: now } : undefined);
          return;
        }
        if (!loopRef.current) {
          pauseAt(loopB);
          return;
        }
        const len = loopB - loopA;
        cur = len > 0 ? loopA + ((cur - loopB) % len) : loopA;
        if (windowInfo && (cur < windowInfo.fromNs || cur > windowInfo.toNs)) {
          void openPackage(pkgUrl, { seconds: (cur - start) / 1e9 });
          return;
        }
      }
      const visibleNs = Math.min(cur,end);
      curRef.current = visibleNs;
      // 平滑路径：时间轴游标/时间标签直接读 store（60fps，不触发 React 渲染）
      const loop = !windowInfo && loopRef.current && speedRef.current <= 1 && loopB - loopA > 2e9 &&
        (wrapped || cur >= loopB - 500e6) ? {startNs:loopA, endNs:loopB, wrapped} : undefined;
      setPlayheadValue(visibleNs, false, loop);
      const recovered = recovery.ready(dtMs, constrained && !period && speedRef.current === 1 &&
        loaded.info.videoTracks.length >= 6 && elapsed >= dtMs && !playbackGate.hasPendingFrames());
      if (dtMs > 50) {
        slowTicks = now - lastSlow > 750 ? 1 : slowTicks + 1;
        lastSlow = now;
        if (!constrained && slowTicks >= 2 && loaded.info.videoTracks.length > 0) {
          constrained = true;
          setReduced(true);
        }
      } else if (constrained && (recovered || now - lastSlow > 2000)) {
        slowTicks = 0;
        constrained = false;
        setReduced(false);
      }
      const sample = panelSample(visibleNs-start, period, speedRef.current, loaded.info.videoTracks.length, constrained);
      if (sample !== undefined ? sample !== lastSample : now - lastCommit >= (constrained ? 200 : 100)) {
        lastSample = sample ?? -1;
        lastCommit = now;
        publishTime(visibleNs, grouped ? undefined : 120, syncVideo);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      active = false;
      cancelAnimationFrame(raf);
    };
    // 注意：cur 从 playheadNs 起步（暂停点续播）
  }, [playing, loaded, dataSource?.kind, dataSource?.samplePeriodNs, windowInfo, pkgUrl, openPackage, pauseAt, changingWindow, lookahead]); // eslint-disable-line react-hooks/exhaustive-deps

  // state → store 镜像：仅暂停态同步（播放中 store 由 tick 独占，回写会倒退）
  useEffect(() => {
    if (playing) return;
    curRef.current = playheadNs;
    setPlayheadValue(playheadNs);
  }, [playheadNs, playing]);

  // seek：视频帧命中
  const seekPlayback = useCallback(
    (t: number) => {
      if (!loaded) return;
      if(liveDsRef.current){
        const ds=liveDsRef.current;
        const latest=ds.latestTime();
        const time=Math.min(latest,Math.max(latest-30e9,t));
        ds.freeze(time);
        setPlaying(false);
        setPlayheadValue(time, true);
        publishTime(time,0);
        return;
      }
      if (windowInfo) {
        if (!Number.isFinite(t)) return;
        t = Math.max(windowInfo.originNs, Math.min(t, windowInfo.endNs));
        if (t < windowInfo.fromNs ||
            (t >= windowInfo.nextNs && windowInfo.next < windowInfo.total)) {
          void openPackage(pkgUrl, {seconds:(t - windowInfo.originNs) / 1e9});
          return;
        }
      }
      cancelHandoff();
      // 通知播放循环从新位置续播 + 游标立即跟上
      seekRef.current = t;
      curRef.current = t;
      setPlayheadValue(t, true);
      publishTime(t);
      const hitsRaw = loaded.pkg.seek_video(t);
      lastHitsRef.current = hitsRaw;
      const hits = JSON.parse(hitsRaw) as { [k: string]: number };
      setFrameState(hits);
    },
    [loaded, publishTime, cancelHandoff, windowInfo, openPackage],
  );
  const onSeek = useCallback((time: number) => {
    leaveReview();
    seekPlayback(time);
  }, [leaveReview, seekPlayback]);

  // The embedding bridge uses xvdata.v2. Sandbox RPC is handled separately.
  useEffect(() => {
    const statePayload = (playingOverride?: boolean) => ({
      timeNs: getPlayheadValue(),
      playing: playingOverride ?? playingRef.current,
      speed,
      t0: loaded?.info.startNs ?? 0,
      t1: loaded?.info.endNs ?? 0,
      src: loaded?.info.url ?? "",
    });
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: string; action?: string; t?: number; speed?: number; id?: number } | null;
      if (d?.type !== "xvdata.v2" || !e.source) return;
      // Only the embedding window, opener or the desktop self-bridge can drive playback.
      if (e.source !== window && e.source !== window.parent && e.source !== window.opener) return;
      if (!d.action) {
        if (e.source === window && d.id != null) {
          (window as unknown as { __xvApiReply?: unknown }).__xvApiReply = d;
        }
        return;
      }
      const replyPayload = (payload: Record<string, unknown>) => {
        try {
          e.source?.postMessage({ type: "xvdata.v2", id: d.id ?? null, ok: true, ...payload }, { targetOrigin: e.origin });
        } catch {
          /* Target window closed */
        }
      };
      const reply = (playingOverride?: boolean) =>
        replyPayload({ event: "state", ...statePayload(playingOverride) });
      const reject=(error:string)=>replyPayload({ok:false,event:"error",error});
      switch (d.action) {
        case "getCapabilities":
          replyPayload({event:"capabilities",protocol:"xvdata.v2",timeUnit:"ns",speedRange:[0.1,16],
            actions:["getCapabilities","getState","getLayout","getVariables","seek","play","pause","setSpeed"],
            events:["ready","state","layoutChanged","error"]});
          break;
        case "seek":
          if (typeof d.t !== "number" || !Number.isFinite(d.t) || d.t<0) return reject("invalid_time");
          onSeek(d.t);
          reply();
          break;
        case "play":
          // 从暂停处续播：先把高频时间落回 state（与播放器按钮语义一致）
          publishTime(getPlayheadValue(), 0);
          setPlaying(true);
          reply(true);
          break;
        case "pause":
          pauseAt();
          reply(false);
          break;
        case "setSpeed":
          if (typeof d.speed !== "number" || !Number.isFinite(d.speed) || d.speed<0.1 || d.speed>16)
            return reject("invalid_speed");
          setSpeed(d.speed);
          replyPayload({event:"state",...statePayload(),speed:d.speed});
          break;
        case "getState":
          reply();
          break;
        case "getLayout": {
          // v2：与「复制分享链接」同一份 JSON（v2 only）
          try {
            const raw = currentLayoutJson();
            replyPayload({ event: "layout", layout: raw ? JSON.parse(raw) : null });
          } catch {
            replyPayload({ event: "layout", layout: null });
          }
          break;
        }
        case "getVariables":
          // v2：变量清单随 layoutChanged/state 由 Workspace 周期上报，这里读缓存
          replyPayload({ event: "variables", vars: (window as unknown as { __xvVars?: unknown }).__xvVars ?? [] });
          break;
        default:
          reject("unsupported_action");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [loaded, onSeek, speed, publishTime, pauseAt]);

  // 步进：先暂停，再沿方向数 count 帧，落在帧表的时间戳上（夹在整段之内）；没有帧表按固定步长
  const onStep = useCallback(
    (dir: 1 | -1, count = 1) => {
      if (!loaded) return;
      setPlaying(false);
      if(liveDsRef.current) return onSeek(getPlayheadValue()+dir*count*stepNs);
      const { startNs, endNs } = loaded.info;
      const base = getPlayheadValue() || curRef.current;
      const target = stepFrames(frameTimesRef.current, base, dir, count, startNs, endNs) ?? base + dir * count * stepNs;
      onSeek(Math.max(startNs, Math.min(endNs, target)));
    },
    [loaded, onSeek, stepNs],
  );

  // B6 全局快捷键：空格 播放/暂停，←/→ 步进（Shift ×10），Home/End 跳两端，Ctrl+O 打开文件，Alt+O 聚焦数据源输入框。
  // 焦点在输入框/下拉里时按键属于输入；焦点在时间轴画布上时方向键由画布处理（不重复触发）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        if (!e.repeat) { showMenu(); chooseRecording(); }
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyO") {
        e.preventDefault();
        closeLaunch();
        setSrcKind("xvp");
        showMenu("address");
        sourceInputRef.current?.select();
        return;
      }
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTypingTarget(e.target) || !loaded || (loaded.info.url === "mem:blank" && !liveDsRef.current)) return;
      // Focused buttons and disclosure summaries handle Space natively.
      if (e.key === " " && !(e.target instanceof Element && e.target.matches("button, summary"))) {
        e.preventDefault();
        togglePlayback();
        return;
      }
      if (isTimelineCanvas(e.target)) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        onStep(e.key === "ArrowRight" ? 1 : -1, e.shiftKey ? 10 : 1);
      } else if (e.key === "Home") {
        e.preventDefault();
        onSeek(liveDsRef.current ? liveDsRef.current.latestTime()-30e9 : loaded.info.startNs);
      } else if (e.key === "End") {
        e.preventDefault();
        onSeek(liveDsRef.current?.latestTime() ?? loaded.info.endNs);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [loaded, onSeek, onStep, togglePlayback, chooseRecording, showMenu, closeLaunch]);

  // 顶栏实时连接：下发请求给实时连接面板（订阅/发布管理在那个窗口里）
  const connectLive = useCallback(async (device?:string) => {
    if (!device && !liveUrl.trim()) return;
    liveSeq.current += 1;
    const seq=liveSeq.current;
    if(!loaded){
      // A pending recording must not replace a newer live connection.
      if (progress) {
        ++openSeqRef.current;
        closeRemote();
        setPkgUrl("");
        setPlaying(false);
      }
      try{
        const mod=await loadXvModule();
        if(seq!==liveSeq.current)return;
        const pkg=mod.XvpPackage.new_live?.();
        if(!pkg)throw Error(t("live.unavailable"));
        const now=Date.now()*1e6;
        const info={url:"mem:live",trackCount:0,channelCount:0,messageCount:0,startNs:now-30e9,endNs:now,videoTracks:[]};
        setLoaded({pkg,info,packPaths:[]});
        setFrameSource(null);
        setChannels([]);
        publishTime(now,0);
      }catch(e){fail(e);return;}
    }
    const proto = device || srcKind === "xvp-stream" ? "xvp" : srcKind;
    const url = device ?? liveUrl.trim();
    setLiveStatus({ state: "connecting", url, protocol: proto });
    setLiveReq({ url, protocol: proto, seq: liveSeq.current });
    // 连接后自动打开实时连接单例（订阅列表/发布/服务管理）
    window.dispatchEvent(new CustomEvent("xv-open-live"));
  }, [liveUrl, srcKind, loaded, fail, publishTime, progress, closeRemote]);

  const disconnectLive = useCallback(() => {
    liveSeq.current += 1;
    setLiveReq({ url: "", protocol: "disconnect", seq: liveSeq.current });
    setLiveStatus({ state: "closed" });
  }, []);

  // C14：加载对比包
  const loadCompare = useCallback(async (file?: File) => {
    const url = compareUrl.trim();
    if ((!url && !file) || compareJob.current) return;
    const controller = new AbortController();
    compareJob.current = controller;
    setCompareBusy(true);
    setCompareError("");
    try {
      const version = file || compareMcap
        ? await openMcapVersion(file ?? url, compareStart, controller.signal)
        : await openVersion(url, sparseFor(url), (id, pkg) => {
          setVersions(cur => cur.map(v => v.id === id ? { ...v, pkg } : v));
        });
      if (controller.signal.aborted) { version.dispose(); return; }
      setVersions(list => [version, ...list]);
      toast(t("app.compareLoaded", { label: version.label, count: version.channels.length }), "ok");
    } catch (error) {
      if (!controller.signal.aborted) setCompareError(String(error).replace("Error:", "").trim().slice(0, 120));
    } finally {
      if (compareJob.current === controller) compareJob.current = null;
      if (!controller.signal.aborted) setCompareBusy(false);
    }
  }, [compareUrl, compareMcap, compareStart]);

  // 重播：回到开头并保持播放
  const onReplay = useCallback(() => {
    if (!loaded) return;
    if(liveDsRef.current){setPlaying(true);return;}
    onSeek(loaded.info.startNs);
  }, [loaded, onSeek]);

  // ================= X1 扩展宿主接线 =================
  // 沙箱 API 背后的取数/播放能力在这里注入（host.ts 的 ExtHostBindings）；全部经 ref 读最新值，
  // 对象只建一次。扩展数据源（X1.4）推来的消息攒在 ExtDataSource 里（openPackage 里认领地址）。
  const channelsRef = useRef(channels);
  channelsRef.current = channels;
  const onSeekRef = useRef(onSeek);
  onSeekRef.current = onSeek;
  const extSourceRef = useRef<ExtDataSource | null>(null);
  const sourceListenersRef = useRef(new Set<(info: ReturnType<ExtHostBindings["source"]>) => void>());
  const [extEpoch, setExtEpoch] = useState(0);
  const extBindingsRef = useRef<ExtHostBindings | null>(null);
  if (!extBindingsRef.current) {
    extBindingsRef.current = {
      source: () => {
        const ds = dataSourceRef.current;
        if (!ds) return null;
        return {
          url: ds.baseUrl,
          channels: channelsRef.current.map((c) => ({
            id: c.id,
            topic: c.topic,
            encoding: c.encoding,
            schemaName: c.schemaName,
            recommendedPanel: (c as { recommendedPanel?: string }).recommendedPanel,
          })),
          startNs: Number(ds.start_time_ns?.() ?? 0),
          endNs: Number(ds.end_time_ns?.() ?? 0),
        };
      },
      rawMessage: (channelId, tNs) => {
        const ds = dataSourceRef.current;
        if (!ds?.raw_message) return null;
        try {
          const m = JSON.parse(ds.raw_message(channelId, tNs)) as { base64?: string; t?: number; topic?: string; size?: number };
          if (!m || !m.base64) return null;
          return { tNs: m.t ?? tNs, topic: m.topic ?? "", base64: m.base64, size: m.size ?? 0 };
        } catch {
          return null;
        }
      },
      message: (channelId, tNs) => {
        const ds = dataSourceRef.current;
        if (!ds?.ros_decode_message) return null;
        try {
          return (JSON.parse(ds.ros_decode_message(channelId, tNs)) as { value?: unknown }).value ?? null;
        } catch {
          return null;
        }
      },
      series: (channelId, path, t0Ns, t1Ns, filter) => {
        const ds = dataSourceRef.current;
        try {
          const r = JSON.parse(ds!.numeric_series(channelId, t0Ns, t1Ns, path, filter ?? "")) as { times?: number[]; values?: (number | null)[] };
          return { times: r.times ?? [], values: r.values ?? [] };
        } catch {
          return { times: [], values: [] };
        }
      },
      tfTree: (tNs) => {
        const ds = dataSourceRef.current;
        if (!ds?.tf_snapshot_multi) return null;
        try {
          // 尽力而为：把 TF 形状的通道都喂给快照（与 3D 面板的选法不同，够 API 用）
          const tfIds = channelsRef.current
            .filter((c) => /(^|\/)tf(_static)?$|FrameTransform/i.test(c.topic + " " + (c.schemaName ?? "")))
            .map((c) => c.id);
          if (tfIds.length === 0) return null;
          return JSON.parse(ds.tf_snapshot_multi(new Uint16Array(tfIds), tNs, "map", 100));
        } catch {
          return null;
        }
      },
      latestLogTime: (channelId, tNs) => {
        const ds = dataSourceRef.current;
        try {
          return ds?.latest_log_time ? ds.latest_log_time(channelId, tNs) : -1;
        } catch {
          return -1;
        }
      },
      onPlayhead: (fn) => subscribePlayhead((tNs) => fn({ timeNs: tNs, playing: playingRef.current, rate: speedRef.current })),
      onSourceChange: (fn) => {
        sourceListenersRef.current.add(fn);
        return () => {
          sourceListenersRef.current.delete(fn);
        };
      },
      seek: (tNs) => onSeekRef.current?.(tNs),
      play: () => {
        publishTime(getPlayheadValue(), 0);
        setPlaying(true);
      },
      pause: () => pauseAt(),
      setPlaybackRate: (rate) => setSpeed(rate),
      layout: () => {
        try {
          return JSON.parse(currentLayoutJson() ?? "null");
        } catch {
          return null;
        }
      },
      query:(id,start,end,limit)=>{
        const rows=dataSourceRef.current?.query_messages?.(id,start,end,"",limit);
        if(!rows)throw Error("Unsupported query");
        return JSON.parse(rows).messages;
      },
      bytes:(id,ns)=>dataSourceRef.current?.raw_message_bytes?.(id,ns),
      playbackState:()=>({timeNs:getPlayheadValue(),playing:playingRef.current,rate:speedRef.current}),
    };
  }
  useEffect(() => {
    setExtHostBindings(extBindingsRef.current);
    return () => setExtHostBindings(null);
  }, []);
  // 启动：落盘扩展读回来并启动后台贡献；?ext=<地址> 的包只在这次会话里
  useEffect(() => {
    void (async () => {
      startLayerPump();
      await loadInstalledExts(message => toast(message, "danger"));
      applyExtThemes();
      const q = new URLSearchParams(window.location.search).get("ext");
      if (q) {
        for (const u of q
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean)) {
          try {
            await installExt(await fetchBytes(u), { from: u,dev:true,review:!/^\/?registry\/extensions\/[a-z0-9.-]+\.xvext$/.test(u) });
          } catch (e) {
            console.warn("[xv-ext] ?ext= 加载失败：", u, String(e).slice(0, 140));
          }
        }
      }
      syncResources(true);
      void refreshUpdates();
      setExtEpoch((v) => v + 1);
    })();
    const check=window.setInterval(()=>{if(!document.hidden)void refreshUpdates();},6*60*60*1000);
    window.addEventListener("online",refreshUpdates);
    return () => { clearInterval(check);window.removeEventListener("online",refreshUpdates);stopLayerPump(); closeExtSourceSession(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 装上 / 移除扩展：皮肤变量表重注入（theme.ts 只切 data-skin，扩展皮肤靠这些 <style>）
  useEffect(() =>
    subscribeExt(() => {
      applyExtThemes();
      syncResources();extThemeChanged();
      setExtEpoch((v) => v + 1);
    }), []);
  // 主题 / 皮肤换了：各沙箱拿新令牌
  useEffect(() => subscribeTheme(() => extThemeChanged()), []);
  // 数据源换了：订阅过 source 事件的沙箱收到新概要。
  // 只跟着 dataSource 走——channels 更新不该重播 source（扩展拿 range 后会被清掉，事件语义是「数据源换了」）
  useEffect(() => {
    resetExtensionData();
    const info = extBindingsRef.current?.source() ?? null;
    for (const fn of sourceListenersRef.current) fn(info);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataSource]);
  // X5.3：postMessage v2 主动事件——向 opener/parent 推 ready / state / error / layoutChanged。
  // 目标 = window.opener 优先（弹窗），否则 parent（iframe 嵌入）；没有就静默。
  const v2Targets = useCallback((): MessageEventSource[] => {
    const out: MessageEventSource[] = [];
    try {
      if (window.opener) out.push(window.opener);
      if (window.parent && window.parent !== window) out.push(window.parent);
    } catch {
      /* 跨源访问异常：跳过 */
    }
    return out;
  }, []);
  const v2Push = useCallback(
    (event: string, payload: Record<string, unknown>) => {
      for (const target of v2Targets()) {
        try {
          (target as Window).postMessage({ type: "xvdata.v2", event, ...payload }, "*");
        } catch {
          /* 目标已关闭 */
        }
      }
    },
    [v2Targets],
  );
  // ready：包加载完成（一次）
  const readyPushedRef = useRef(false);
  useEffect(() => {
    if (!loaded || loaded.info.url === "mem:blank" || readyPushedRef.current) return;
    readyPushedRef.current = true;
    v2Push("ready", { url: loaded.info.url, channels: loaded.info.channelCount, startNs: loaded.info.startNs, endNs: loaded.info.endNs });
  }, [loaded, v2Push]);
  // error：打开失败（每次）
  useEffect(() => {
    if (error) v2Push("error", { message: error });
  }, [error, v2Push]);
  // state：播放状态变化（playing / speed 翻转时推一次；播放头不推——调用方 getState/SEEK 可拉）
  useEffect(() => {
    v2Push("state", { timeNs: playheadNs, playing, speed, t0: loaded?.info.startNs ?? 0, t1: loaded?.info.endNs ?? 0, src: loaded?.info.url ?? "" });
  }, [playing, speed, v2Push]); // eslint-disable-line react-hooks/exhaustive-deps
  // layoutChanged：布局存于 localStorage（saveLayoutV2），同页写入不触发 storage 事件——
  // 嵌入模式下每秒比对一次序列化内容，变了才推（轻量：字符串比对）
  const layoutSigRef = useRef("");
  useEffect(() => {
    if (!loaded) return;
    const timer = setInterval(() => {
      try {
        const raw = currentLayoutJson() ?? "";
        const sig = `${raw.length}:${raw.slice(-64)}`;
        if (sig !== layoutSigRef.current) {
          const first = layoutSigRef.current === "";
          layoutSigRef.current = sig;
          if (!first) v2Push("layoutChanged", { layout: raw ? JSON.parse(raw) : null });
        }
      } catch {
        /* ignore */
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [loaded, v2Push]); // eslint-disable-line react-hooks/exhaustive-deps

  // e2e 与排查用的钩子
  useEffect(() => {
    (window as unknown as { __xvExt?: unknown }).__xvExt = {
      list: () =>
        listInstalled().map((e) => ({
          name: e.manifest.name,
          version: e.manifest.version,
          displayName: e.manifest.displayName,
          from: e.from,
          dev: !!e.dev,
          disabled: e.disabled,
          permissions: e.manifest.permissions,
          panels: (e.manifest.contributes.panels ?? []).map((p) => `${e.manifest.name}/${p.type}`),
        })),
      install: async (bytes: Uint8Array, opts?: { from?: string; sha256?: string; dev?: boolean }) => {
        const e = await installExt(bytes, { from: opts?.from ?? "api", sha256: opts?.sha256, dev: opts?.dev });
        return { name: e.manifest.name, version: e.manifest.version };
      },
      installFromRegistry: async (url: string, name: string) => {
        const reg = await fetchRegistry(url);
        const entry = reg.extensions.find((x) => x.name === name);
        if (!entry) throw new Error(`注册表里没有 ${name}`);
        const e = await installFromRegistry(reg.bundled?BUNDLED_REGISTRY_URL:url, entry);
        return { name: e.manifest.name, version: e.manifest.version };
      },
      remove: (name: string) => removeExt(name).then(() => undefined),
      errors: (name: string) => errorsOf(name),
      denied: (name: string) => Object.fromEntries(deniedOf(name)),
      themes: () => extThemes(),
      source: () => {
        const ds = dataSourceRef.current;
        if (!ds || (ds as { kind?: string }).kind !== "ext") return null;
        const ext = ds as unknown as ExtDataSource;
        const start = Number(ext.start_time_ns());
        const end = Number(ext.end_time_ns());
        return { kind: "ext", url: ext.baseUrl, finished: ext.isFinished, messages: ext.message_count(), channels: ext.channel_count(), durationS: (end - start) / 1e9 };
      },
    };
    return () => {
      delete (window as unknown as { __xvExt?: unknown }).__xvExt;
    };
  }, []);

  const isLive = !!dataSource && (dataSource as { kind?: string }).kind === "live";
  useEffect(()=>{
    const ds=liveDsRef.current;
    if(!isLive || !ds) return;
    if(!playing){ds.freeze(getPlayheadValue());return;}
    ds.unfreeze();
    const tick=()=>{
      const now=ds.end_time_ns();
      curRef.current=now;
      setPlayheadValue(now);
      publishTime(now,0);
    };
    tick();
    const timer=window.setInterval(tick,50);
    return ()=>clearInterval(timer);
  },[isLive,playing,publishTime,dataSource]);

  const videoEntries = useMemo(() => {
    if (!loaded) return [];
    return loaded.info.videoTracks.map((track, i) => ({
      trackId: track.id,
      frameIndex: frameState[Number(track.id)] ?? -1,
      label: t("panel.cameraIndex", {index:i}),
    }));
  }, [loaded, frameState, lang]);

  const blank = loaded?.info.url === "mem:blank" && !isLive;
  const connected = liveStatus?.state === "open" || liveStatus?.state === "connecting";
  const currentFile = recording.current?.key === pkgUrl ? recording.current.file : undefined;
  const logNotice = currentFile && loaded && !isLive ? recording.current?.notice : undefined;
  const activeSample = catalog.samples.find(s => s.url === loaded?.info.url) ??
    (loaded && scenarioAt(pkgUrl)==="streaming" ? catalog.samples.find(s=>s.id==="streaming") : undefined);
  // A streamed XVP package keeps its last frame after disconnect. A file-backed
  // MCAP window, on the other hand, gets an internal conversion URL.
  const streamUrl = loaded && /^wss?:\/\//i.test(loaded.info.url) ? loaded.info.url : undefined;
  const sourceUrl = !loaded || blank || loaded.info.url === "mem:live" ? "" : streamUrl ?? pkgUrl;
  const sampleName = activeSample?.name ?? catalog.samples.find(s => s.url === sourceUrl)?.name;
  const project = useMemo(() => sourceUrl ? projectSource(sourceUrl, {
    file: streamUrl || scenarioAt(sourceUrl) ? undefined : currentFile, sample: sampleName, webBase: isDesktop() ? undefined : location.href,
  }) : undefined, [sourceUrl, streamUrl, currentFile, sampleName]);

  const bookmark = new URLSearchParams(location.search);
  // An authorized shared interval uses the recording clock, including when
  // the current MCAP facade contains only one conversion window.
  const clipOrigin = windowInfo?.originNs ?? loaded?.info.startNs;
  const clipLimit = windowInfo?.endNs ?? loaded?.info.endNs;
  const clipStart = Number(bookmark.get("t"));
  const clipEnd = Number(bookmark.get("clipEnd"));
  const initialClip = loaded && clipOrigin != null && clipLimit != null &&
    sourceUrl.startsWith("/cloud/media/") && sourceUrl === bookmark.get("pkg") &&
    clipStart >= 0 && clipEnd > clipStart && clipOrigin + clipEnd * 1e9 <= clipLimit
    ? { a: clipOrigin + Math.round(clipStart * 1e9), b: clipOrigin + Math.round(clipEnd * 1e9) }
    : undefined;
  const workspaceKey = loaded?.workspaceUrl ?? loaded?.info.url ?? pkgUrl;
  const reviewRecording = !windowInfo && !blank && dataSource?.kind === "xvp" ? loaded?.pkg : undefined;
  useEffect(() => {
    if (!reviewLink || !reviewRecording) return;
    if (!reviewLink.recording) setReviewLink({ ...reviewLink, recording: reviewRecording });
    else if (reviewLink.recording !== reviewRecording) setReviewLink(null);
  }, [reviewLink, reviewRecording]);
  const activeReview = reviewRecording && reviewLink?.recording === reviewRecording ? reviewLink : null;
  const openReviewClock = () => {
    if (!reviewRecording || typeof BroadcastChannel === "undefined" || !globalThis.crypto?.randomUUID) return;
    if (activeReview?.leader) return activeReview.session;
    const session = crypto.randomUUID();
    setReviewLink({ session, leader: true, recording: reviewRecording });
    return session;
  };
  const start = sampleStart?.url === workspaceKey ? sampleStart : undefined;
  const recentProjects = useMemo(() => recent.map(item => {
    const sample = !item.local && catalog.samples.find(entry => entry.url === item.url);
    if (sample) return {...item, name:sample.name};
    return item.local ? item : {...item, name:item.name.split(/[?#]/)[0]};
  }), [recent, catalog.samples]);
  const launchLabel = isLive ? t("app.connected") : project?.name ?? "";
  const launchSource = useCallback(async (target: LaunchTarget) => {
    if (target.kind === "sample" || (target.kind === "recent" && catalog.samples.some(s => s.url === target.url))) {
      const mode = target.kind;
      const same = loaded && target.url === (loaded.workspaceUrl??loaded.info.url) && !liveDsRef.current;
      if (mode==="sample" && target.seconds!==undefined && Number.isFinite(target.seconds)) {
        if(same) {
          setPlaying(false);
          seekPlayback(loaded.info.startNs+Math.round(target.seconds*1e9));
        } else jumpToSample.current={url:target.url,seconds:target.seconds};
      }
      if (same && mode === "recent" && !previewLayout.current) return closeLaunch();
      if (!same) setLoaded(null);
      setSampleStart(prev => ({url:target.url, mode, serial:(prev?.serial ?? 0) + 1}));
      return launchUrl(target.url);
    }
    if (target.kind === "demo-live") {
      setLiveUrl("ws://127.0.0.1:9099");
      setSrcKind("rosbridge");
      return openLiveAddress();
    }
    if (target.kind === "live") return openLiveAddress();
    if (target.kind === "url") return launchUrl(target.url.trim());
    if (target.kind === "recent") {
      if (loaded && target.url===loaded.info.url && !liveDsRef.current) return closeLaunch();
      if (target.url.startsWith("local:")) return openLocalDir();
      const file = recentFiles.current.get(target.url);
      if (file) return openRecording(file);
      if (!recent.find(r => r.url === target.url)?.local) return launchUrl(target.url);
      if (target.url.startsWith("mem:local/protocol/")) return fileInput.current?.click();
    }
    if (isDesktop()) {
      try {
        const path = await desktopPickPath(target.kind === "directory" ? "dir" : "file");
        if (path) launchUrl(path);
      } catch (e) { closeLaunch(); fail(e); }
    } else if (target.kind === "directory") {
      await openLocalDir();
    } else fileInput.current?.click();
  }, [catalog.samples, loaded, seekPlayback, closeLaunch, launchUrl, openLiveAddress, openLocalDir, openRecording, recent, fail]);

  // Playback updates the sensor panels, but the mounted file, recorder and
  // update dialogs do not consume frame indices. Their own state still updates.
  // extEpoch also changes on locale swaps sharing the same base language.
  const ordinal = recording.current?.ordinal;
  const blocked = deviceBusy || loading || !!progress;
  const appBar = useMemo(() => {
    const themeAction = theme === "light" ? t("app.toDarkTitle") : t("app.toLightTitle");
    const skinLabels = { studio: "Studio", cloud: header.cloud, paper: header.paper, cockpit: "Cockpit" };
    return (
      <header className="xv-header xv-appbar">
        <button className="xv-header__brand" data-launch-home="" data-idle={!loaded || undefined}
          aria-label={t("start.page")} title={t("start.page")} onClick={showLaunch}><Brand /></button>
        <div className="xv-menubar" id="xv-appbar-menus" />
        <OpenMenu page={menu} show={showMenu} fileInput={fileInput} sourceInput={sourceInputRef}
          onFile={openFiles} onOpen={launchSource} onLaunch={showLaunch}
          canDirectory={isDesktop() || supportsLocalDir()} recent={recentProjects}
          requiresFile={url=>!recentFiles.current.has(url)}
          kind={srcKind} setKind={setSrcKind} address={srcKind==="xvp" ? inputUrl : liveUrl}
          setExtensionUrl={setInputUrl} setAddress={srcKind==="xvp" ? setInputUrl : setLiveUrl}
          connected={connected} reconnect={liveStatus?.state==="error"} compare={!!comparePkg}
          onConnect={()=>void connectLive()} onDisconnect={disconnectLive}/>
        <ProjectBadge project={project} live={liveStatus} stream={!!streamUrl}
          notice={logNotice} ordinal={ordinal} page={menu} show={showMenu}/>
        <div id="xv-appbar-search" />
        <Suspense fallback={null}>
          <DeviceCenter onBusyChange={setDeviceBusy} open={openUrl} live={url=>{
            setSrcKind("xvp-stream");setLiveUrl(url);void connectLive(url);
          }}/>
        </Suspense>
        <button className="xv-btn xv-look-toggle" aria-label={t("ux.appearance")} title={header.settings}
          aria-expanded={menu==="settings"} aria-controls="xv-app-settings"
          onClick={()=>showMenu(menu==="settings"?undefined:"settings")}>
          <Icon name="settings" size={16}/>
        </button>
        <Button className="xv-theme-toggle" variant="ghost" icon={theme === "light" ? "moon" : "sun"}
          aria-label={themeAction} title={themeAction} onClick={toggleTheme}/>
        <label className="xv-language" title={t("app.langTitle")}>
          <Icon name="globe" size={16}/>
          <select className="xv-select xv-language-select" value={getLocale()}
            onChange={e => setLocale(e.target.value)} aria-label={t("app.langAria")}>
            {Object.entries(languageNames).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
            {contributions("languages").filter(c=>!Object.hasOwn(languageNames,c.locale!)).map(c=>
              <option key={c.uid} value={c.locale}>{c.title}</option>)}
          </select>
          <Icon name="chevron-down" size={12}/>
        </label>
        <div id="xv-app-settings" className="xv-look" role="group" aria-label={header.settings} data-open={menu==="settings"}>
        <strong>{header.settings}</strong>
        <div><span>{header.skin}</span>
        <div className="xv-seg" role="radiogroup" aria-label={t("app.skinTitle")} title={t("app.skinTitle")}>
          {SKINS.map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              data-skin-option={s}
              aria-checked={skin === s}
              className={`xv-seg__item${skin === s ? " xv-seg__item--on" : ""}`}
              onClick={() => setSkin(s)}
              title={t("app.skinTitle") + " · " + skinLabels[s]}
            >
              {skinLabels[s]}
            </button>
          ))}
        </div>
        </div>
        {contributions("settings").some(c=>!c.panel)&&<div>
          <Button variant="ghost" icon="sliders" onClick={()=>{showMenu();window.dispatchEvent(new CustomEvent("xv-plugin-settings"));}}>{t("ext.global")}</Button>
        </div>}
        {extThemes().length>0&&<div><span>{t("view.extensions")}</span>
          <select className="xv-select" aria-label={t("ext.view.cThemes",{n:extThemes().length})} data-extension-skins=""
            value={skin.includes(".")?skin:""} onChange={e=>setSkin(e.target.value||DEFAULT_SKIN)}>
            <option value="">{header.skin}</option>
            {extThemes().map(c=><option key={c.skin} value={c.skin}>{c.title} · {c.ext}</option>)}
          </select></div>}
        </div>
        {menu === "compare" && (
          <div className="xv-compare-entry" role="group" aria-label={header.compare}>
            <strong>{header.compare}</strong>
            <input
              className="xv-input xv-input--lg"
              aria-label={t("app.compareUrl")}
              value={compareUrl}
              onChange={(e) => setCompareUrl(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && loadCompare()}
              placeholder={t("app.compareUrl")}
            />
            <label>{t("compare.mcapStart")} <input className="xv-input" type="number" min={0} step="any"
              value={compareStart} onChange={e => setCompareStart(Math.max(0, Number(e.target.value) || 0))} /></label>
            <input type="file" hidden ref={comparePicker} accept=".mcap" onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void loadCompare(file);
            }} />
            <Button disabled={compareBusy} onClick={() => comparePicker.current?.click()}>{t("compare.localMcap")}</Button>
            {comparePkg&&<><select aria-label={t("lab.source")} className="xv-select" value={comparePkg.id}
              onChange={e=>{const id=+e.target.value;setVersions(list=>[...list.filter(v=>v.id===id),...list.filter(v=>v.id!==id)])}}>
              {versions.map(v=><option key={v.id} value={v.id}>#{v.id} · {v.label}</option>)}</select>
              <Button size="sm" onClick={()=>{comparePkg.dispose();setVersions(list=>list.filter(v=>v.id!==comparePkg.id))}}>{t("lab.unload")}</Button></>}
            <Button size="lg" onClick={() => void loadCompare()} disabled={compareBusy || !compareUrl.trim()} title={t("app.compareTitle")}>
              {t("app.load")}
            </Button>
            <Button variant="ghost" onClick={()=>showMenu()}>{t("device.close")}</Button>
            {compareError && <span role="alert" className="xv-header__error">{compareError}</span>}
          </div>
        )}
        <Suspense fallback={null}>
          <VersionCenter open={aboutOpen} setOpen={setAboutOpen} blocked={blocked}
            recent={recent} source={isLive || streamUrl || workspaceKey !== sourceUrl ? "" : sourceUrl}
            elapsed={()=>loaded ? (getPlayheadValue()-loaded.info.startNs)/1e9 : 0}
            restore={!sourceUrl && !connected && !waitingForDesktop && !pkgUrl ? (url,seconds)=>{
              updateRestore.current={url,seconds};
              launchUrl(url);
            } : undefined}/>
        </Suspense>
      </header>
    );
  }, [
    extEpoch, header, skin, theme, menu, showMenu, showLaunch, openFiles, launchSource, recentProjects,
    srcKind, inputUrl, liveUrl, connected, liveStatus, connectLive, disconnectLive, project, streamUrl,
    logNotice, ordinal, openUrl, comparePkg, compareUrl, compareStart, compareBusy, compareError,
    versions, loadCompare, aboutOpen, blocked, recent, isLive, workspaceKey, sourceUrl, loaded,
    waitingForDesktop, pkgUrl, launchUrl,
  ]);
  return (
    <div className="xv-app">
      {launch.page && <Suspense fallback={null}>
        <LaunchPage {...catalog} source={launchLabel} recent={recentProjects}
          desktop={isDesktop()} canDirectory={isDesktop() || supportsLocalDir()}
          skip={launch.skip} onSkip={launch.save} onClose={closeLaunch}
          onAbout={() => setAboutOpen(true)} onOpen={launchSource}/>
      </Suspense>}
      {appBar}

      {guideOpen && <Suspense fallback={null}>
        <QuickStart desktop={isDesktop()} onClose={() => setGuideOpen(false)}
          onOpen={url => { setGuideOpen(false); launchUrl(url); }} />
      </Suspense>}
      {!launch.page && error && (
        <NetErrorBox message={error} urlHint={currentFile ? undefined : pkgUrl}
          onRetry={retryRef.current ?? undefined}>
          {scenarioAt(pkgUrl)==="streaming" ? <div className="xv-neterror__hint" data-stream-missing="">
            {trainingText(projectCopy.streamMissing,getLocale())}
            {import.meta.env.DEV && <div><code>{generateStreamCommand}</code></div>}
            <Button size="sm" data-stream-fallback="" onClick={()=>launchSource({kind:"sample",url:"/samples/fusion"})}>
              {catalog.samples.find(s=>s.id==="fusion")?.name ?? t("start.vehicle")}
            </Button>
          </div> : undefined}
        </NetErrorBox>
      )}
      {loading && progress && currentFile && <div className="xv-file-progress">
        <span className="xv-file-name" title={currentFile.name}>{currentFile.name}</span>
        <span role="status">{t(({
          index:"local.index",read:"local.read",convert:"local.convert",open:"local.workspace",
        } as const)[progress.phase])}</span>
        <progress aria-label={t("app.loading")} max={progress.total} value={progress.total ? progress.bytes : undefined}/>
        {progress.total && <span>{Math.floor(progress.bytes*100/progress.total)}%</span>}
        <span>{mcapReadLabel(progress.bytes,currentFile.size)}</span>
        <Button size="sm" onClick={cancelRecording}>{t("settings.cancel")}</Button>
      </div>}
      {loading && !progress && <div style={{ padding: "var(--xv-space-16)", color: "var(--xv-text-dim)" }}>{localLoading || t("app.loading")}</div>}

      {/* Keep the current workspace mounted while browsing examples. */}
      {loaded && (
        <>
          {activeReview && <Suspense fallback={null}><ReviewClock key={activeReview.session}
            session={activeReview.session} source={workspaceKey} leader={activeReview.leader} follow={reviewFollow}
            startNs={loaded.info.startNs} endNs={loaded.info.endNs}
            read={() => ({ timeNs:getPlayheadValue(), playing:playingRef.current, speed:speedRef.current })}
            apply={remote => {
              if (remote.speed !== speedRef.current) setSpeed(remote.speed);
              if (!remote.playing && playingRef.current) { pauseAt(remote.timeNs); return; }
              if (remote.playing !== playingRef.current ||
                  Math.abs(getPlayheadValue() - remote.timeNs) > (remote.playing ? 250e6 : 0)) seekPlayback(remote.timeNs);
              if (remote.playing !== playingRef.current) setPlaying(remote.playing);
            }} /></Suspense>}
          <Suspense fallback={<div role="status">{t("app.loading")}</div>}>
          <Workspace
            key={start?.serial}
            sampleStart={start?.mode}
            tutorial={start?.tutorial}
            previewLayout={previewLayout}
            pkgKey={workspaceKey}
            onShowLaunch={showLaunch}
            onPickFile={chooseRecording}
            onConnectSource={openLiveAddress}
            onShowGuide={showGuide}
            projectName={launchLabel}
            projectLocation={isLive ? displayAddress(liveStatus?.url ?? "") : project?.location}
            desktop={isDesktop()}
            openReviewClock={openReviewClock}
            toggleReviewFollow={activeReview && !activeReview.leader && typeof BroadcastChannel !== "undefined"
              ? () => setReviewFollow(value => !value) : undefined}
            reviewFollow={reviewFollow}
            sample={blank ? undefined : activeSample ?? catalog.samples.find(s=>!s.telemetry && s.url===pkgUrl)}
            lang={getLocale()}
            dataSource={dataSource ?? undefined}
            pkg={loaded.pkg}
            channels={channels}
            timeNs={playheadNs}
            t0={isLive ? (liveDsRef.current?.latestTime() ?? playheadNs) - 30e9 : loaded.info.startNs}
            t1={isLive ? (liveDsRef.current?.latestTime() ?? playheadNs) : loaded.info.endNs}
            frameSource={isLive ? null : frameSource}
            videoEntries={isLive ? [] : videoEntries}
            onSeek={onSeek}
            loaded={loaded}
            compare={comparePkg} versions={versions} offsetVersion={offsetVersion}
            liveConnectReq={liveReq}
            onLiveStatus={setLiveStatus}
            liveSink={liveSink}
            onXvpPackage={onXvpPackage}
            keyframeTimes={isLive ? [] : keyframeTimes}
            bufferedTracks={isLive ? [] : bufferedTracks}
            playing={playing}
            onTogglePlay={blank ? undefined : togglePlayback}
            onReplay={blank ? undefined : onReplay}
            loop={loopOn}
            onToggleLoop={blank ? undefined : () => setLoopOn(!loopOn)}
            loopRegion={loopRegion}
            initialClip={initialClip}
            onLoopRegionChange={setLoopRegion}
            onStep={blank ? undefined : onStep}
            speed={speed}
            onSpeedChange={blank ? undefined : rate => { leaveReview(); setSpeed(rate); }}
            onPacksReady={() => {
              // History can finish after the user has already sought. Never replay
              // a time captured when the background request was scheduled.
              if (!loaded || liveDsRef.current || frameSourceRef.current !== frameSource) return;
              const raw = loaded.pkg.seek_video(getPlayheadValue());
              if (raw === lastHitsRef.current) return;
              lastHitsRef.current = raw;
              setFrameState(JSON.parse(raw) as Record<number, number>);
            }}
          />
          </Suspense>
          {/* U2 底部状态栏：包统计 + Workspace portal 的加载进度与提示 */}
      {windowInfo && !isLive && <Suspense fallback={null}><McapNavigation info={windowInfo} busy={changingWindow}
        cancel={() => pauseAt()} open={position => "seconds" in position
          ? onSeek(windowInfo.originNs + Math.round(position.seconds * 1e9))
          : void openPackage(pkgUrl,position)} /></Suspense>}
          {loaded && (
            <div className="xv-statusbar">
              {isLive ? <>
                <strong>{liveStatus?.state==="connecting"?t("ux.connecting"):liveStatus?.state==="closed"||liveStatus?.state==="error"?t("app.notConnected"):playing?t("ux.live"):t("ux.replay")}</strong>
                {!playing && liveStatus?.state==="open" && <Button size="sm" onClick={()=>setPlaying(true)}>{t("ux.live")}</Button>}
                <span className="xv-statusbar__stat">{t("stats.channels")} <b>{channels.length}</b></span>
                <span className="xv-statusbar__stat">{t("stats.messages")} <b>{liveDsRef.current?.message_count().toLocaleString()}</b></span>
                <span className="xv-statusbar__stat">{t("live.ring")} <b>{((liveDsRef.current?.residentBytes()??0)/1048576).toFixed(1)} / 16 MiB</b></span>
                {!!liveDsRef.current?.droppedOversize() && <span className="xv-statusbar__slow">{t("live.oversize",{count:liveDsRef.current.droppedOversize()})}</span>}
              </> : blank ? null : <>
              <span className="xv-statusbar__stat">{t("stats.tracks")} <b>{loaded.info.trackCount}</b></span>
              <span className="xv-statusbar__stat">{t("stats.channels")} <b>{loaded.info.channelCount}</b></span>
              <span className="xv-statusbar__stat">{t("stats.messages")} <b>{loaded.info.messageCount.toLocaleString()}</b></span>
              <span className="xv-statusbar__stat">{t("stats.duration")} <b>{((loaded.info.endNs - loaded.info.startNs) / 1e9).toFixed(2)}s</b></span>
              <span className="xv-statusbar__stat">{t("stats.videoTracks")} <b>{loaded.info.videoTracks.length}</b></span>
              </>}
              {playing && !isLive && reduced && <span className="xv-statusbar__slow">{t("player.reduced")}</span>}
              <GateStatus videoEntries={videoEntries}/>
              {netFault && (
                <span className="xv-statusbar__netfail" role="status" data-netfail="1">
                  {t("neterr.statusBar", { reason: netErrorPresentation(netFault.message).reason })}
                  <Button size="sm" onClick={requestRetryAll}>
                    {t("neterr.retry")}
                  </Button>
                </span>
              )}
              {rangeUnsupported && (
                <span className="xv-statusbar__norange" role="status" data-norange="1">
                  {t("neterr.noRange")}
                  <span className="xv-statusbar__norange-hint">{t("neterr.noRangeHint")}</span>
                </span>
              )}
              <div id="xv-status-extra" />
            </div>
          )}
        </>
      )}
      <ToastHost />
    </div>
  );
}

export default App;
