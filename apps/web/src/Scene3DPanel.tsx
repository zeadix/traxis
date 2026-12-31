import { lazy, Suspense, useContext } from "react";
import { modelTitle, modelMessage } from "./models/modelText";
import { readBindings } from "./models/bindings";
import type { ModelBinding } from "./models/types";
import {CloudQueue,type ExpandedCloud} from "./scene/cloudQueue";
import { getPlayheadValue, subscribePlayhead, seekGeneration } from "./playheadStore";
import { PanelControls } from "./panels/controls";
import { missingTf } from "./wasm";
import type { ObjectLink } from "./scene/parse";
/**
 * 3D 场景面板：
 * - SceneUpdate 通道（json）：EntityStore 累积实体（id 替换/deletions/lifetime）→ 图元渲染；
 * - PointCloud 通道（foxglove.PointCloud / PointCloud2）：pointcloud_framed → 点渲染；
 * - 相机：轨道（拖拽旋转 / 滚轮缩放 / 右键平移 target）+ 2D 正交俯视切换；
 * - 渲染：WebGPU（alpha blend、billboard 文字、点云 quad 展开）。
 */
import { getLocale, t } from "./i18n";
import { visualFeedback } from "./scene/feedback";
import { useEffect, useMemo, useRef, useState } from "react";
import { RenderInfoOverlay, type RenderInfo } from "./scene/RenderInfoOverlay";
import { ScenePicker, SceneTool } from "./scene/SceneControls";
import { Icon } from "./ui/Icon";
import { Button } from "./ui/Button";
import { EmptyState, ErrorNote } from "./ui/States";
import { appendEnvTriangles } from "./scene/environment";
import { axisRedraw, drawAxisGizmo } from "./scene/axisGizmo";
import type { DataSource } from "./datasource";
import { subscribeTheme } from "./theme";
import { defaultCloudPoints, pointBudget, readSceneStyle, type SceneStyle, type CloudStyle } from "./scene/appearance";
import { sceneAppearance } from "./scene/skinEnvironment";
import { prof } from "./perf";
import { EntityStore } from "./scene/store";
import { isJoint, isRobotInput, useRobot, useRobotGoals, useRobotMeshes } from "./robot/useRobot";
import { RobotControls } from "./robot/RobotControls";
import { pickLink, RobotLayer, robotCamera } from "./robot/robotScene";
import { rosCloudFields } from "./scene/rosCloudFields";
import { DisplayPaintBuffers, paintCloud, legendGradient, type CloudFrame, type CloudLegend, type PaintedCloud } from "./scene/cloudPaint";
import {CloudImportError,cropCloud,exportCloud,importCloud,pickPoint} from "./scene/cloudTools";
import {download} from "./review";
import { extLayerEntities, subscribeExtLayers } from "./extensions/manager";

import { isCameraSync, loadCameraState, publishCamera, saveCameraState, setCameraSync, subscribeSyncCameras } from "./scene/cameraStore";
import {
  SceneLinks,
  INSTANCE_STRIDE,
  mergeScenes,
  parseSceneUpdate,
  type FrameResolver,
  type FrameXform,
} from "./scene/parse";
import {
  createSceneRenderer,
  buildCamera,
  type SceneRenderer,
} from "./scene/renderer";
import type { SceneBuffers } from "./scene/renderer";
import { createSceneRenderer2D } from "./scene/renderer2d";
import { createSceneRendererWebGL2 } from "./scene/rendererWebGL2";
import {
  decodePointCloud, unpackCloud, needsCloudTransform,
  pickColorMode,
  type PointCloudMessage,
  type PointColorMode,
} from "./scene/pointcloud";
import { combinePoints, joinVertices, mapCloud } from "./scene/cloudGeometry";
import { getSharedDevice } from "./gpu/video-pipeline";
import { ensurePacksForChannels } from "./loader";
import { isDeviceScene, isSceneChannel, tfChannelOptions, useTfSelection } from "./panels/registry";
import { useDevices } from "./pro/context";
import { scope } from "./pro/signals";
import type { DeviceLayer, DeviceStatus } from "./scene/deviceLayer";
import { spatialOptions, standardPosition, worldCamera, type SpatialOptions } from "./scene/spatial";
import { SpatialControls } from "./scene/SpatialControls";
import { loadModel, getCachedModel, modelKey, type GltfMesh } from "./scene/gltf";
import { screenToGround, distance3 } from "./scene/measure";
import { reconcileTransforms, TransformInputs } from "./scene/transformInputs";
import { isRosPoseStamped, isRosSceneChannel, poseFrameReady, rosToEntities, type RosDecoded } from "./ros/scene";

const ModelControls=lazy(()=>import("./models/ModelControls").then(m=>({default:m.ModelControls})));
type ModelRuntime=typeof import("./models/instances");
const emptyDevice:DeviceStatus={mode:"missing",frame:"",ids:[]};

export interface Scene3DPanelProps extends ObjectLink {
  playing?: boolean;
  comparisonCamera?: { group: object; enabled: boolean; initial?: { yaw:number; pitch:number; dist:number; target:number[] } };
  ds: DataSource | null;
  /** 可选通道清单（面板内选择场景/TF 绑定） */
  channels: { id: number; topic: string; encoding: string; kind?: string; schemaName?: string; sceneBounds?: number[] | null }[];
  /** 初始绑定场景通道（工作台播种）；面板内可改 */
  channelId: number | null;
  timeNs: number;
  /** 合成渲染的场景通道列表（topic 可见性；缺省 = 仅主通道）。点云通道仍走主通道路径 */
  sceneChannels?: number[];
  /** 面板下拉选择 topic = solo（工作台更新 bindId 与 topic 列表） */
  onTopicSolo?: (channelId: number | null) => void;
  /** 包 URL（按需加载：确保 TF/场景通道所在轨道的 pack 已下载） */
  pkgUrl?: string;
  /** 面板实例 id（相机状态按此隔离持久化，重挂载不重置视角） */
  panelId?: string;
  robotFixedFrame?: string;
  /** 工具栏与面板配置共同修改该面板的 visibility.grid。 */
  onGridChange: (enabled: boolean) => void;
  /** 图元/参考元素可见性（缺省全可见） */
  visibility?: {
    cubes?: boolean;
    spheres?: boolean;
    cylinders?: boolean;
    arrows?: boolean;
    lines?: boolean;
    triangles?: boolean;
    texts?: boolean;
    poses?: boolean;
    grid?: boolean;
    car?: boolean;
  };
}

const EMPTY_SCENE: SceneBuffers = {
  lines: { vertexData: new Float32Array(0), vertexCount: 0, transparent: new Uint8Array(0), transparentCount: 0 },
  triangles: { vertexData: new Float32Array(0), vertexCount: 0, transparent: new Uint8Array(0), transparentCount: 0 },
  meshes: {
    cube: { opaque: { vertexData: new Float32Array(0), count: 0 }, transparent: { vertexData: new Float32Array(0), count: 0 } },
    sphere: { opaque: { vertexData: new Float32Array(0), count: 0 }, transparent: { vertexData: new Float32Array(0), count: 0 } },
    cylinder: { opaque: { vertexData: new Float32Array(0), count: 0 }, transparent: { vertexData: new Float32Array(0), count: 0 } },
    cone: { opaque: { vertexData: new Float32Array(0), count: 0 }, transparent: { vertexData: new Float32Array(0), count: 0 } },
  },
  texts: { vertexData: new Float32Array(0), vertexCount: 0, labels: [], droppedCount: 0 },
  center: [0, 0, 0],
  radius: 10,
};

// Merge the bounds already computed for culling, without walking every vertex twice.
function chunkBounds(points: NonNullable<SceneBuffers["points"]>) {
  const min: [number,number,number] = [Infinity,Infinity,Infinity];
  const max: [number,number,number] = [-Infinity,-Infinity,-Infinity];
  for (const chunk of points.chunks ?? []) for (let k=0;k<3;k++) {
    min[k]=Math.min(min[k],chunk.min[k]);
    max[k]=Math.max(max[k],chunk.max[k]);
  }
  return points.vertexCount ? {min,max} : null;
}

// Cache only immutable, untransformed samples. TF can change between two
// lidar scans, so the previous world positions must never be transformed again.
type CloudSample = { stamp:number; frame:string; points:Float32Array };
const recentClouds = new WeakMap<DataSource,Map<number,CloudSample>>();
function readCloud(ds:DataSource, id:number, time:number, fixed:string, resolve?:FrameResolver, stamp=-1) {
  const reuse = ds.kind==="xvp" && stamp>=0;
  let cache = reuse ? recentClouds.get(ds) : undefined;
  let sample = cache?.get(id);
  if (!sample || sample.stamp!==stamp) {
    const raw = ds.ros_pointcloud2_framed!(id,time);
    const count = new DataView(raw.buffer,raw.byteOffset,4).getUint32(0,true);
    const points = new Float32Array(raw.buffer,raw.byteOffset+4,count*7);
    const frame = new TextDecoder().decode(raw.subarray(4+count*28));
    sample={stamp,frame,points};
    if(reuse && count && raw.byteLength<=8*1024*1024) {
      if(!cache) recentClouds.set(ds,cache=new Map());
      cache.delete(id);
      if(cache.size>=2)cache.delete(cache.keys().next().value!);
      cache.set(id,sample);
    }
  }
  const {points,frame}=sample;
  return cloudInFrame(points,frame,fixed,resolve);
}

function cloudInFrame(points:Float32Array, frame:string, fixed:string, resolve?:FrameResolver) {
  if (!fixed || frame===fixed) return mapCloud(points);
  const tf=resolve?.(frame);
  if (!tf) throw new Error(t("scene3d.cloudTf",{frame}));
  return mapCloud(points,tf);
}

/** 场景中心/半径与点云边界的并集（场景用 AABB 近似 center±radius）。 */
function unionBounds(scene: SceneBuffers, bounds: { min: [number, number, number]; max: [number, number, number] } | null) {
  if (!bounds) return;
  const sMin = [scene.center[0] - scene.radius, scene.center[1] - scene.radius, scene.center[2] - scene.radius];
  const sMax = [scene.center[0] + scene.radius, scene.center[1] + scene.radius, scene.center[2] + scene.radius];
  const min = [0, 1, 2].map((i) => Math.min(sMin[i], bounds.min[i]));
  const max = [0, 1, 2].map((i) => Math.max(sMax[i], bounds.max[i]));
  scene.center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  scene.radius = Math.max(1, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2);
}

const colorLabels = {
  auto: "scene3d.colorAuto", flat: "scene3d.colorFlat", field: "scene3d.colorFieldGradient",
  "rgba-separate": "scene3d.colorRgba", packed: "scene3d.colorPacked",
} as const;
const cropLabels = {lo:"scene3d.clipLo",hi:"scene3d.clipHi",radius:"scene3d.clipRadius"} as const;
type PickedShape = "cube" | "sphere" | "cylinder" | "cone";

export function Scene3DPanel({ linkedObject, onLinkObject, playing = false, comparisonCamera, ds, channels, channelId: initialChannelId, timeNs, visibility, onGridChange, sceneChannels, onTopicSolo, pkgUrl, panelId, robotFixedFrame }: Scene3DPanelProps) {
  const lang = getLocale();
  // 绑定自治：场景通道 / TF 通道 / fixed frame 全部面板内管理
  const [channelId, setChannelId] = useState<number | null>(initialChannelId);
  // TF 变换流：默认全部 TF 通道合并（ROS 的 /tf 与 /tf_static），也可以只选一个或关闭
  const tfSelection = useTfSelection(channels);
  const tfIds = tfSelection.ids;
  const tfKey = tfSelection.key;
  // 外部绑定变化同步（设置面板改 topic 时生效）
  useEffect(() => {
    setChannelId(initialChannelId);
  }, [initialChannelId]);

  const bound = channels.find((c) => c.id === channelId);
  const {active,choose}=useDevices();
  const deviceGroup=bound && isDeviceScene(bound)?scope(bound):"";
  const selectedPart=active[deviceGroup]??"";
  const deviceLayer=useRef<DeviceLayer|undefined>(undefined);
  const [deviceInfo,setDeviceInfo]=useState(emptyDevice);
  const flightPosition=!!bound && standardPosition(bound);
  const devicePickLabel=t(/^traxis\.pro\.(quadruped|wheel-leg|hexapod|biped|tracked)$/.test(bound?.schemaName??"")?
    "scene3d.footPick":"scene3d.devicePart");
  const schemaName = bound?.schemaName;
  const kind = bound?.kind;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // A new canvas is necessary when an earlier backend already owns its context.
  const [canvasGen, setCanvasGen] = useState(0);
  const nextBackend = useRef<"webgpu" | "webgl2" | "2d">("webgpu");
  const [sceneFallback, setSceneFallback] = useState<string>();
  const [softwareRenderer, setSoftwareRenderer] = useState<string>();
  const rendererRef = useRef<SceneRenderer | null>(null);
  const camKey = `${pkgUrl ?? ""}#${panelId ?? "default"}`;

  const [savedCam] = useState(() => loadCameraState(camKey));
  const axis = useRef<ReturnType<typeof axisRedraw> | null>(null);
  /** 相机/取景状态落盘（重挂载、关闭重开都不丢视角） */
  const fixedFrameRef = useRef(savedCam?.fixedFrame ?? robotFixedFrame ?? "");
  /** 用户是否手动调整过视角：调整过就永不自动取景（播放/数据到达都不许动镜头） */
  const userMovedRef = useRef(savedCam?.moved ?? false);
  const persistCam = () => {
    axis.current?.changed();
    saveCameraState(camKey, cameraRef.current, lastFitRef.current, fixedFrameRef.current, userMovedRef.current);
    if (!comparisonCamera || comparisonCamera.enabled)
      publishCamera(camKey, cameraRef.current, comparisonCamera?.group); // U6 相机同步：开启时广播给其他 3D 面板
  };
  // U6 相机同步：收到其他面板的相机 → 套用并重绘（key 相同的是自己，跳过）
  const [camSync, setCamSync] = useState(isCameraSync);
  useEffect(() => {
    if (!(comparisonCamera?.enabled ?? camSync)) return;
    return subscribeSyncCameras((cam, key, group) => {
      if (group !== comparisonCamera?.group || key === camKey) return;
      const target = group ? cameraRef.current.target : cam.target;
      cameraRef.current = { ...cameraRef.current, ...cam, target };
      axis.current?.changed();
      setMode2D(cam.mode2D);
      userMovedRef.current = true;
      const r = rendererRef.current;
      const sc = sceneRef.current;
      if (r && sc) r.render(sc, cameraRef.current);
      saveCameraState(camKey, cameraRef.current, lastFitRef.current, fixedFrameRef.current, userMovedRef.current);
    });
  }, [camSync, camKey, comparisonCamera]);
  const cameraRef = useRef<{ yaw: number; pitch: number; dist: number; mode2D: boolean; target?: [number, number, number] }>(
    savedCam?.camera ?? { yaw: 0.8, pitch: 0.6, dist: 30, mode2D: false },
  );
  const sceneRef = useRef<SceneBuffers | null>(null);
  const storeByChannel = useRef(new Map<number, EntityStore>());
  const lastChannelRef = useRef<number | null>(null);
  const [stats, setStats] = useState("");
  const [error, setError] = useState("");
  const [mode2D, setMode2D] = useState(savedCam?.camera.mode2D ?? false);
  const gizmoRef = useRef<HTMLCanvasElement | null>(null);
  const [fields, setFields] = useState<{ name: string }[]>([]);
  const [fixedFrame, setFixedFrame] = useState(savedCam?.fixedFrame ?? robotFixedFrame ?? "");
  const objectRefs = useRef(new SceneLinks());
  const linkedSelection = useRef(false);
  const [selected, setSelected] = useState<{ type: PickedShape; index: number; transparent?: boolean }[]>([]);
  const selectionRef = useRef(selected);
  selectionRef.current = selected;
  const lastFitRef = useRef(savedCam?.fittedKey ?? "");
  // 换包：允许新包重新取景一次
  useEffect(() => {
    lastFitRef.current = "";
  }, [pkgUrl]);
  const sceneRefRaw = useRef<SceneBuffers | null>(null);
  const [tfInfo, setTfInfo] = useState<{ fixed: string; frames: string[]; warnings: string[] } | null>(null);
  const [tfError, setTfError] = useState("");
  const [softwareGl,setSoftwareGl]=useState(false);
  const [backendLabel, setBackendLabel] = useState("");
  // 测量工具（3D 补强）
  const [measureMode, setMeasureMode] = useState(false);
  const [cloudTools,showCloud]=useState(false);
  const analysisTools = useRef<HTMLDivElement>(null);
  const [pickCloud,snapToCloud]=useState(false);
  const [cloudFile,attachCloud]=useState<Float32Array>();
  const cloudInput = useRef<HTMLInputElement>(null);
  const [cloudName, setCloudName] = useState("");
  const [cloudError, setCloudError] = useState<CloudImportError | string>("");
  const cloudRequest = useRef(0);
  useEffect(() => () => { cloudRequest.current++; }, []);
  const [clip,setClip]=useState({lo:"",hi:"",radius:"",frames:1});
  const cloudHistory = useRef<{key:string; time:number; frames:CloudFrame[]; bytes:number}[]>([]);
  const rawExport = useRef<() => Float32Array>(() => new Float32Array());
  const cloudCache = useRef(new Map<number, {key:string; inputs:TransformInputs; frame:CloudFrame; decoded?:ReturnType<typeof decodePointCloud>; bytes:number}>());
  const rosCache = useRef(new Map<number, {time:number; entities:ReturnType<typeof rosToEntities>}>());
  const [displayPaint] = useState(() => new DisplayPaintBuffers());
  const painted = useRef(new WeakMap<CloudFrame, {key:string; result:PaintedCloud; display:boolean}>());
  const [legends, setLegends] = useState<CloudLegend[]>([]);
  const host = useContext(PanelControls);
  const [localPreset,saveLocal] = useState<typeof cameraRef.current>();
  const controls = host?.win.type === "scene3d" ? host : null;
  const [localBindings,saveBindings]=useState<ModelBinding[]>();
  const rawBindings=controls?controls.win.settings?.models:localBindings;
  const bindings=useMemo(()=>readBindings(rawBindings),[rawBindings]);
  const [models,setModels]=useState<ModelRuntime>();
  const [assetRevision,setAssetRevision]=useState(0);
  const [warning,setWarning]=useState("");
  const primary=bindings[0];
  const customModels=bindings.length>1 || primary.source!=="auto";
  useEffect(()=>{
    if(!customModels)return;
    let disposed=false;
    let unsubscribe:(()=>void)|undefined;
    void import("./models/instances").then(m=>{
      if(disposed)return;
      setModels(m);
      unsubscribe=m.subscribeAssets(()=>setAssetRevision(v=>v+1));
    }).catch(()=>{if(!disposed)setWarning("missingEntity");});
    return ()=>{disposed=true;unsubscribe?.();};
  },[customModels]);
  useEffect(()=>models?.restoreBound(bindings),[models,bindings]);
  const modelKeyPart=useMemo(()=>JSON.stringify(bindings)+"|"+assetRevision+"|"+!!models,[bindings,assetRevision,models]);
  const modelChannels=useMemo(()=>channels.filter(c=>bindings.some(b=>b.jointTopic===c.topic || b.poseTopic===c.topic)),[bindings,channels]);
  const modelWarning=customModels ? warning.split(",").map(modelMessage).filter(Boolean).join(" · ") : "";
  const [localSpatial,setLocalSpatial]=useState<SpatialOptions>(()=>spatialOptions());
  const spatial=controls?spatialOptions(controls.win.settings):localSpatial;
  const spatialKey=spatial.view+"|"+spatial.hidden.join(",");
  const lastWorld=useRef<{view:string;target:[number,number,number]}|undefined>(undefined);
  const changeSpatial=(next:SpatialOptions)=>{
    if(!controls)setLocalSpatial(next);
    else if(next.view!==spatial.view)controls.set("spatialView",next.view);
    else controls.set("spatialLayers",next.hidden);
  };
  // A layout can suggest an opening view for a wide survey or a small object.
  // It must never overwrite a saved user camera or a change during playback.
  const initial = (comparisonCamera?.initial ?? controls?.win.settings?.initialView) as Partial<typeof cameraRef.current> | undefined;
  const initialView = initial && [initial.yaw,initial.pitch,initial.dist].every(Number.isFinite)
    && initial.dist! > 0 && Array.isArray(initial.target) && initial.target.length===3 && initial.target.every(Number.isFinite)
    ? {yaw:initial.yaw,pitch:initial.pitch,dist:initial.dist,target:[...initial.target]} : undefined;
  const savedView = controls?.win.settings?.viewPreset as typeof cameraRef.current | undefined;
  const preset = controls ? (savedView && [savedView.yaw,savedView.pitch,savedView.dist].every(Number.isFinite)
    && savedView.dist > 0 && typeof savedView.mode2D === "boolean"
    && (!savedView.target || (Array.isArray(savedView.target) && savedView.target.length===3 && savedView.target.every(Number.isFinite))) ? savedView : undefined) : localPreset;
  const savePreset = (camera:typeof cameraRef.current) => {
    if (controls) controls.set("viewPreset",camera);
    else saveLocal(camera);
  };
  const [track,trackID]=useState(false);
  const [picked,inspectPoint]=useState<ReturnType<typeof pickPoint>>();
  useEffect(()=>{inspectPoint(undefined);setMeasurePts([]);},[channelId,fixedFrame]);
  const applyPreset = (name: string) => {
    const cam = cameraRef.current;
    const keepDist = cam.dist;
    switch (name) {
      case "front": cam.yaw = 0; cam.pitch = 0.12; break;
      case "rear": cam.yaw = Math.PI; cam.pitch = 0.12; break;
      case "left": cam.yaw = Math.PI / 2; cam.pitch = 0.12; break;
      case "right": cam.yaw = -Math.PI / 2; cam.pitch = 0.12; break;
      case "top": break;
      case "iso": cam.yaw = 0.8; cam.pitch = 0.6; break;
      default:
        applyHomeViewRef.current?.();
        break;
    }
    cam.mode2D = name === "top";
    setMode2D(cam.mode2D);
    cam.dist = keepDist;
    cam.target = lastWorld.current ? [...lastWorld.current.target]
      : poseOnly && primaryBoundsRef.current ? [...primaryBoundsRef.current.center] : [0, 0, 0];
    userMovedRef.current = true;
    persistCam();
    const r = rendererRef.current;
    const sc = sceneRef.current;
    if (r && sc) r.render(sc, cameraRef.current);
    (window as unknown as { __xvCamera?: unknown }).__xvCamera = { ...cameraRef.current };
  };
  /** 预设要用到 applyHomeView（定义在后面），经 ref 解耦 */
  const applyHomeViewRef = useRef<(() => void) | null>(null);
  // U6 对象检查器：单选时读实例记录（尺寸/位置/颜色），浮卡展示
  const [inspector, setInspector] = useState<{
    type: string; index: number; size: [number, number, number]; pos: [number, number, number];
    color: string; alpha: number;
  } | null>(null);
  const [measurePts, setMeasurePts] = useState<[number, number, number][]>([]);
  const tfFramesRef = useRef<Map<string, FrameXform>>(new Map());
  const isRosCloud = /pointcloud2/i.test(schemaName ?? "");
  const isPointcloud = !/pointcloud2/i.test(schemaName ?? "") && ((!!schemaName && /pointcloud/i.test(schemaName)) || kind === "pointcloud");
  // The shared mesh cache is bounded. Track only requests awaiting a redraw
  // here, and detach the previous source before a late result can invalidate it.
  const modelRequests=useRef(new Set<string>());
  useEffect(()=>{
    const active=modelRequests.current;
    return ()=>{active.clear();modelRequests.current=new Set();};
  },[ds]);
  const [modelEpoch, setModelEpoch] = useState(0);
  /** 通道 → (logTime, 已解析的 SceneUpdate)：避免同一消息重复 JSON 解析 */
  const msgCache = useRef(new Map<number, { t: number; update: unknown }>());
  /** 每通道已构建场景缓存：key = logTime|固定帧|主题|可见性|模型版本 */
  const channelSceneCache = useRef(new Map<number, { key: string; inputs: TransformInputs; scene: NonNullable<ReturnType<EntityStore["buildScene"]>> }>());
  /** 上一次场景输入签名（相同则跳过重建） */
  const lastSceneSigRef = useRef("");
  /** SceneUpdate 专有计数（模型/轴），其它路径置 0 */
  const auxCountRef = useRef({ models: 0, poses: 0 });
  /** 渲染信息快照（供"渲染信息"浮层高频读取，不触发 React 重渲染） */
  const renderInfoRef = useRef<RenderInfo | null>(null);
  // 渲染信息浮层开关（持久化：跨会话保留用户选择）
  const [showInfo, setShowInfo] = useState(() => {
    try {
      return localStorage.getItem("xv-render-info") === "1";
    } catch {
      return false;
    }
  });
  const toggleShowInfo = () =>
    setShowInfo((v) => {
      try {
        localStorage.setItem("xv-render-info", v ? "0" : "1");
      } catch {
        /* 忽略 */
      }
      return !v;
    });
  /** 主通道包围盒（回中目标）：只由 panel 绑定的那条通道决定 */
  const primaryBoundsRef = useRef<{ center: [number, number, number]; radius: number } | null>(null);
  // 卸载（含 pack 到位后的重挂载）前保存相机，避免镜头被重置
  useEffect(() => {
    return () => saveCameraState(camKey, cameraRef.current, lastFitRef.current, fixedFrameRef.current, userMovedRef.current);
  }, [camKey]);
  /** 主题切换 → 重新解析（文字/线条颜色按背景做过适配） */
  const [themeEpoch, setThemeEpoch] = useState(0);
  useEffect(() => subscribeTheme(() => setThemeEpoch((e) => e + 1)), []);
  const [localStyle, setLocalStyle] = useState<SceneStyle>({});
  const inputStyle = controls ? controls.win.settings?.sceneStyle : localStyle;
  const style = useMemo(() => readSceneStyle(inputStyle), [inputStyle]);
  const renderLimit = pointBudget(style);
  // A smaller display budget must not silently reduce the decoded data used
  // for clipping, trails or export. Paused scans keep their full precision.
  const decodeLimit = Math.max(defaultCloudPoints, renderLimit);
  const appearance = useMemo(() => sceneAppearance(style), [style, themeEpoch]);
  useEffect(() => {
    const canvas = gizmoRef.current;
    if (mode2D || !canvas) return;
    const redraw = axisRedraw(() => cameraRef.current, cam => drawAxisGizmo(canvas, cam, appearance.environment));
    axis.current = redraw;
    const observer = new ResizeObserver(redraw.invalidate);
    observer.observe(canvas);
    window.addEventListener("resize", redraw.invalidate);
    canvas.addEventListener("contextrestored", redraw.invalidate);
    redraw.invalidate();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", redraw.invalidate);
      canvas.removeEventListener("contextrestored", redraw.invalidate);
      redraw.dispose();
      axis.current = null;
    };
  }, [mode2D, appearance]);
  const bindingPaint=useMemo(()=>appearance.forTopic(bound?.topic),[appearance,bound?.topic]);
  // Changing a gradient does not invalidate decoded clouds or model geometry.
  // Auto contrast uses a different reference color when switching to a flat fill.
  const paintKey = useMemo(() => {
    const {backdrop, gradientStrength} = appearance.environment;
    const flat = backdrop === "flat" || gradientStrength === 0;
    return themeEpoch + "|" + flat + "|" + JSON.stringify({...style, backdrop:undefined, gradientStrength:undefined});
  }, [themeEpoch, style, appearance]);
  const environmentRef = useRef({paintKey, environment:appearance.environment});
  useEffect(() => {
    const previous = environmentRef.current;
    const environment = appearance.environment;
    environmentRef.current = {paintKey, environment};
    const scene = sceneRef.current;
    if (!scene || previous.paintKey !== paintKey ||
        (previous.environment.gradientStrength === environment.gradientStrength &&
         previous.environment.backdrop === environment.backdrop)) return;
    sceneRef.current = {...scene, appearance:environment};
    Object.assign(window, {__xvSceneRef:sceneRef.current});
    rendererRef.current?.render(sceneRef.current, cameraRef.current);
  }, [appearance, paintKey]);
  const primaryCloud = appearance.cloudFor(bound?.topic);
  const colorMode = primaryCloud.mode ?? "auto";
  const colorField = primaryCloud.field || "z";
  const pointSize = style.mode === "original" ? 2 : style.cloud?.size ?? 2;
  const setCloud = (patch: CloudStyle) => {
    const topic = bound?.topic;
    const current = topic && style.topics?.[topic];
    const next = current && current.cloud && topic
      ? {...style, topics: {...style.topics, [topic]: {...current, cloud: {...current.cloud, ...patch}}}}
      : {...style, cloud: {...style.cloud, ...patch}};
    if (controls) controls.set("sceneStyle", next);
    else setLocalStyle(next);
  };
  useEffect(() => { Object.assign(cameraRef.current, {pointSize}); }, [pointSize]);
  const resolveModel = (model: { url?: string; data?: string | number[] | Uint8Array }): GltfMesh | null | undefined => {
    const key = modelKey(model);
    if (!key) return null;
    const cached = getCachedModel(key);
    const requests=modelRequests.current;
    if (cached === undefined && !requests.has(key)) {
      requests.add(key);
      void loadModel(model).then(() => {
        if(requests.delete(key) && requests===modelRequests.current)setModelEpoch(e=>e+1);
      });
    }
    return cached;
  };
  const [robotTools,showRobot]=useState(false);
  const robot=useRobot(ds,channels,timeNs,true);
  const {model:urdf,error:urdfError,settings:robotSettings}=robot;
  const single = !urdf && (!sceneChannels?.length || (sceneChannels.length===1 && sceneChannels[0]===channelId));
  const poseOnly = single && isRosPoseStamped(bound);
  // Follow moving poses unless a saved camera or the user's own choice takes precedence.
  const [followChoice, setFollow] = useState<boolean>();
  const follow = followChoice ?? (poseOnly && !savedCam?.moved);
  const followRef = useRef(follow);
  followRef.current = follow;
  const {goals,sig:goalSig}=useRobotGoals(ds,robot,channels,timeNs);
  const {meshes:robotMeshes,warning:meshWarning}=useRobotMeshes(robot,pkgUrl ?? ds?.baseUrl ?? "");
  const vis = {
    cubes: visibility?.cubes !== false,
    spheres: visibility?.spheres !== false,
    cylinders: visibility?.cylinders !== false,
    arrows: visibility?.arrows !== false,
    lines: visibility?.lines !== false,
    triangles: visibility?.triangles !== false,
    texts: visibility?.texts !== false,
    poses: visibility?.poses !== false,
    grid: visibility?.grid !== false,
    car: !urdf && !deviceGroup && visibility?.car !== false && primary.source==="auto",
  };

  const visibilityKey = JSON.stringify(vis);
  // The workspace may pass a fresh array or visibility object for the same
  // bindings on every tick. Resolve channel type, name and paint per layout,
  // keeping the original layer order for picking and per-topic statistics.
  const layerKey = sceneChannels?.join(",");
  const sceneOptions = useMemo(() => channels.filter(isSceneChannel), [channels]);
  const layers = useMemo(() => {
    const byId = new Map(sceneOptions.map(c => [c.id,c]));
    const ids = sceneChannels?.length ? sceneChannels : [channelId];
    const entries = ids.map(id => {
      const channel = id === null ? undefined : byId.get(id);
      if (!channel || isRobotInput(channel)) return;
      return {
        channel, short: channel.topic.split("/").pop() ?? String(id),
        paint: appearance.forTopic(channel.topic),
        cloud: channel.kind === "pointcloud" || /pointcloud/i.test(channel.schemaName ?? ""),
      };
    });
    return {ids, entries, cloud: entries.some(item => item?.cloud)};
  }, [sceneOptions, appearance, layerKey, channelId]);

  // 渲染器初始化（共享 device）；设备丢失时自动重建（渲染器内部 onLost 触发）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    const force2D = new URLSearchParams(window.location.search).get("renderer") === "2d";
    const replace = (start: "webgpu" | "webgl2" | "2d", reason: string) => {
      if (cancelled) return;
      nextBackend.current = start;
      setBackendLabel("");
      setSceneFallback(reason);
      setCanvasGen(g => g + 1);
    };
    const glLost = () => replace("2d", "lost");
    const init = async () => {
      let r: SceneRenderer | null = null;
      const first = force2D ? "2d" : nextBackend.current;
      if (first === "webgpu") {
        const device = await getSharedDevice();
        if (cancelled) return;
        if (device) {
          r = await createSceneRenderer(canvas, async () => device,
            () => replace(canvasGen === 0 ? "webgpu" : "webgl2", "lost"));
          if (cancelled) { r?.destroy(); return; }
          if (!r) return replace("webgl2", "webgpu");
        }
      }
      if (!r && first !== "2d") {
        try { r = createSceneRendererWebGL2(canvas); }
        catch { return replace("2d", "webgl2"); }
        if (r) {
          canvas.addEventListener("webglcontextlost", glLost);
          if (first === "webgpu") setSceneFallback("webgpu");
        } else setSceneFallback("webgl2");
      }
      if (!r) r = createSceneRenderer2D(canvas);
      if (!r) return;
      if (force2D) setSceneFallback("forced");
      if (r.backend === "webgpu") setSceneFallback(undefined);
      rendererRef.current = r;
      setSoftwareGl(canvas.dataset.softwareGl === "true" && canvas.dataset.msaa === "off");
      setSoftwareRenderer(canvas.dataset.softwareGpu ?? canvas.dataset.softwareGl);
      setBackendLabel(r.backend ?? "");
      const scene = sceneRef.current;
      if (scene) {
        if (scene.texts.labels.length > 0) r.setTextAtlas(scene.texts.labels);
        Object.assign(window, { __xvCamera: { ...cameraRef.current }, __xvSceneRef: scene });
        r.render(scene, cameraRef.current);
      }
    };
    queueMicrotask(() => { if (!cancelled) void init(); });
    // 磁贴尺寸变化（布局稳定/拖拽分割条）时补渲染——暂停状态下无人触发重绘，
    // 否则首帧若在 0 尺寸时画的会一直保持空白
    const ro = new ResizeObserver(() => {
      const r = rendererRef.current;
      if (!r || !sceneRef.current) return;
      // ResizeObserver fires once at attachment too. All three renderers
      // have already sized the backing store when they submit the first frame.
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.max(1, Math.floor(canvas.clientWidth*dpr)) ||
          canvas.height !== Math.max(1, Math.floor(canvas.clientHeight*dpr))) {
        r.render(sceneRef.current, cameraRef.current);
      }
    });
    ro.observe(canvas);
    return () => {
      cancelled = true;
      canvas.removeEventListener("webglcontextlost", glLost);
      rendererRef.current?.destroy();
      rendererRef.current = null;
      ro.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasGen]);

  // 轨道控制：左键拖动旋转 / 右键（或中键、Shift+左键）平移 / 滚轮缩放
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    type Mode = "orbit" | "pan";
    let dragging: Mode | null = null;
    let lastX = 0;
    let lastY = 0;

    // 用 buttons 位掩码判定：右键=2、中键=4（比只依赖 pointerdown 的 button 稳，
    // 部分环境右按下发的 button 值不可靠，会导致右键拖拽被当成旋转）
    const modeOf = (e: PointerEvent): Mode | null => {
      const b = e.buttons;
      if (b & 6) return "pan"; // 右键(2) 或 中键(4)
      if (b & 1) return e.shiftKey ? "pan" : "orbit"; // 左键（Shift 改平移）
      return null;
    };

    const down = (e: PointerEvent) => {
      dragging = modeOf(e) ?? (e.button === 2 || e.button === 1 ? "pan" : "orbit");
      lastX = e.clientX;
      lastY = e.clientY;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        /* 某些环境不支持捕获，忽略 */
      }
      if (e.button === 2) e.preventDefault();
    };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      // 拖拽过程中按键状态优先（松手后 buttons 归零 → 结束）
      const mode = modeOf(e) ?? dragging;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      userMovedRef.current = true;
      const cam = cameraRef.current;
      const scene = sceneRef.current;
      if (mode === "orbit") {
        // 水平方向：向右拖 → 场景跟手向右转（相机反向绕行）
        cam.yaw -= dx * 0.01;
        cam.pitch = Math.max(-1.5, Math.min(1.5, cam.pitch + dy * 0.01));
      } else if (scene) {
        // 真平移：按当前距离把屏幕位移换算成 target 偏移（右方向 + 世界 Z）
        if (followRef.current) setFollow(false);
        const k = (cam.dist * 1.2) / Math.max(1, canvas.clientHeight);
        const rx = Math.cos(cam.yaw);
        const ry = Math.sin(cam.yaw);
        cam.target = cam.target ?? ([...scene.center] as [number, number, number]);
        // 水平方向：向右拖 → 画面跟手右移（目标点左移）
        cam.target[0] += dx * k * ry;
        cam.target[1] -= dx * k * rx;
        cam.target[2] += dy * k;
      }
      const r = rendererRef.current;
      if (r && scene) r.render(scene, cam);
      (window as unknown as { __xvCamera?: unknown }).__xvCamera = { ...cam };
      persistCam();
    };
    const up = (e: PointerEvent) => {
      dragging = null;
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        /* 忽略 */
      }
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      userMovedRef.current = true;
      const cam = cameraRef.current;
      cam.dist = Math.max(0.5, cam.dist * (e.deltaY > 0 ? 1.1 : 0.9));
      const r = rendererRef.current;
      const scene = sceneRef.current;
      if (r && scene) r.render(scene, cam);
      (window as unknown as { __xvCamera?: unknown }).__xvCamera = { ...cam };
      persistCam();
    };
    const noMenu = (e: Event) => e.preventDefault();

    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("wheel", wheel, { passive: false });
    canvas.addEventListener("contextmenu", noMenu);
    return () => {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("wheel", wheel);
      canvas.removeEventListener("contextmenu", noMenu);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    };
  }, [canvasGen]);

  // 2D/3D 切换
  useEffect(() => {
    cameraRef.current.mode2D = mode2D;
    (window as unknown as { __xvCamera?: unknown }).__xvCamera = { ...cameraRef.current };
    const r = rendererRef.current;
    const scene = sceneRef.current;
    if (r && scene) r.render(scene, cameraRef.current);
  }, [mode2D]);

  // 按需加载：确保 TF 通道与合成通道所在轨道的 pack 已下载（关闭的面板不下载）。
  // 可见性清单（sceneChannels）里常常混着相机/图像通道——它们的 pack 由 worker 的视频
  // 路径取（见 frameWorkerMain 的说明），场景合成也从读不到它们的几何：整包拉一遍纯属
  // 浪费，还会跨线程重复下载（去重契约只在单个包实例内成立）。这里只取场景通道。
  const [localEpoch, refresh] = useState(0);
  const dataEpoch = localEpoch + (controls?.packEpoch ?? 0);
  useEffect(() => {
    if (!ds || !pkgUrl) return;
    const sceneIds = new Set(sceneOptions.map(c => c.id));
    // 合成清单与场景重建同源（sceneChannels 非空用它，否则落到 [channelId]）
    const synth = sceneChannels && sceneChannels.length > 0 ? sceneChannels : channelId != null ? [channelId] : [];
    const ids = [...tfIds, ...synth.filter(id => sceneIds.has(id)), ...modelChannels.map(c=>c.id)].filter((x): x is number => typeof x === "number");
    if (ids.length === 0) return;
    let disposed = false;
    ensurePacksForChannels(ds, pkgUrl, [...new Set(ids)]).then((r) => {
      if (!disposed && r.loadedPacks.length > 0) refresh(n=>n+1);
    });
    return () => { disposed = true; };
  }, [ds, pkgUrl, tfKey, layerKey, channelId, sceneOptions, modelChannels]);

  // TF 快照（声明在场景 effect 之前：同一 playhead 变化先更新变换再重建场景）
  const lastTfSigRef = useRef("");
  useEffect(() => {
    lastTfSigRef.current = "";
  }, [ds]);
  // Effects below depend on tfKey directly. The TF effect resolves the new
  // snapshot first, even when a paused playhead hasn't moved.
  const [layerEpoch, setLayerEpoch] = useState(0);
  const transformRoot = useRef("");
  const [robotWarning, warnRobot] = useState("");
  const robotLayer = useRef(new RobotLayer());
  const focusRobot = useRef<ReturnType<typeof robotCamera>>(undefined);
  useEffect(()=>{
    robotLayer.current.clear();
    warnRobot("");
    focusRobot.current = undefined;
    lastSceneSigRef.current = "";
    if (urdf) lastFitRef.current = "";
  },[urdf,robotMeshes]);
  // A sandbox layer invalidates the scene only when its rendered entities change.
  useEffect(() => subscribeExtLayers(() => setLayerEpoch(e => e + 1)), []);
  /** 仅当实际变换改变时重建几何。重复的静态 TF 和没有 TF 的时钟更新都可复用。 */
  const tfVersionRef = useRef(0);
  useEffect(() => {
    const updateTransforms = (next: Map<string, FrameXform>) => {
      const previous = tfFramesRef.current;
      if (!reconcileTransforms(previous, next)) return;
      tfFramesRef.current = next;
      tfVersionRef.current += 1;
    };
    if (!ds || tfIds.length === 0) {
      transformRoot.current="";
      updateTransforms(new Map());
      lastTfSigRef.current = "";
      setTfInfo(null);
      setTfError("");
      return;
    }
    // TF 消息没变（logTime 相同）且固定帧没变 → 跳过重解析与 setState
    // （否则播放时每 100ms 做一次 wasm JSON 快照 + React 重渲染）
    // latest_log_time clamps to the first sample even before it arrives.
    // Distinguish that future value from an eligible transform and retry
    // once the playhead crosses it. A new MCAP window has its own history.
    const tfSig = `${lang}:${dataEpoch}:${fixedFrame}:${tfKey}:${tfIds.map((id) => {
      const stamp = ds.latest_log_time?.(id, timeNs) ?? -1;
      return stamp > timeNs ? -1 : stamp;
    }).join(",")}`;
    if (tfSig === lastTfSigRef.current) return;
    lastTfSigRef.current = tfSig;
    try {
      const snap = JSON.parse(ds.tf_snapshot_multi!(Uint16Array.from(tfIds), timeNs, fixedFrame, 4)) as {
        fixed: string;
        warnings: string[];
        frames: Record<string, { parent: string; ageNs: number; mat4: number[] }>;
      };
      const map = new Map<string, FrameXform>();
      for (const [name, f] of Object.entries(snap.frames)) {
        // wasm mat4 列主序 → 行主序 3x3
        map.set(name, {
          m: new Float32Array([f.mat4[0], f.mat4[4], f.mat4[8], f.mat4[1], f.mat4[5], f.mat4[9], f.mat4[2], f.mat4[6], f.mat4[10]]),
          t: [f.mat4[12], f.mat4[13], f.mat4[14]],
        });
      }
      transformRoot.current=snap.fixed;
      updateTransforms(map);
      const frames = Object.keys(snap.frames).sort();
      setTfInfo(prev => prev && prev.fixed === snap.fixed &&
        prev.frames.length === frames.length && frames.every((f,i) => f === prev.frames[i]) &&
        prev.warnings.length === snap.warnings.length && snap.warnings.every((s,i) => s === prev.warnings[i])
        ? prev : { fixed:snap.fixed, frames, warnings:snap.warnings });
      setTfError("");
    } catch (e) {
      transformRoot.current="";
      updateTransforms(new Map());
      setTfInfo(null);
      const reason = String(e).replace("Error:", "").trim();
      setTfError(missingTf(reason) ? "missing" : reason.slice(0, 80));
    }
  }, [ds, tfKey, timeNs, fixedFrame, dataEpoch, lang]);

  // 默认固定帧：优先"车身系"，这样自车位于网格原点（与 Foxglove 初始视角一致）。
  // 用户一旦手动选过就不再覆盖。
  const autoFixed = useRef(true);
  useEffect(() => {
    if (!autoFixed.current || fixedFrame !== "" || !tfInfo) return;
    const pref = tfInfo.frames.find((f) => /^(body|base_link|base_footprint|ego_?vehicle|vehicle|base)$/i.test(f));
    if (pref) {
      fixedFrameRef.current = pref;
      setFixedFrame(pref);
    }
  }, [tfInfo, fixedFrame]);

  const tfResolver = (): FrameResolver | undefined => {
    const map = tfFramesRef.current;
    if (map.size === 0) return undefined;
    return (frameId) => map.get(frameId) ?? null;
  };

  // ---- 相机自动适配：通道/场景尺寸变化时重设距离与目标点 ----
  // （否则默认 30m 观察距离下，半径几米的小场景物体只占画面几个像素）
  /**
   * 相机自适应：**只对"进入某个场景"取景一次**。
   *
   * 规则（用户约定）：镜头位置/缩放/方向只在以下情况变化
   *   1. 首次进入该通道且场景已有几何；
   *   2. 切换场景通道（换了数据源，语义上必须重新取景）；
   *   3. 换包；
   *   4. 用户点「回中」（显式请求）。
   *
   * 其它一律不动：勾选/取消 topic 可见性、播放推进、TF 抖动都不会重置镜头。
   * TF 未就绪时先不取景（避免实体还在原点就锁定视角，TF 到位后实体跳到真实
   * 坐标而镜头留在原点）。
   */
  const fitCamera = (buffers: SceneBuffers, channelId: number | null) => {
    const key = `${channelId}:${fixedFrame}`;
    if (userMovedRef.current) return; // 用户已手动调过视角 → 任何自动取景都不许动镜头
    if (lastFitRef.current === key) return; // 该通道已取景过，永不自动重复
    // TF is resolved earlier in this effect cycle. React's tfInfo can still be
    // stale on a paused first paint, with no subsequent geometry invalidation.
    const awaitingTf = tfIds.length > 0 && !tfFramesRef.current.size;
    if (buffers.radius <= 0) {
      // X2.3：几何还没到，但清单里带了这一通道的 sceneBounds（转换期预计算）→ 先按它取景：
      // 打开即有一帧「大概在哪」的合理视角，几何到了之后 fitCamera 正常收尾
      const bounds = channels.find((c) => c.id === channelId)?.sceneBounds;
      if (bounds && bounds.length === 6 && bounds.every((v) => Number.isFinite(v)) && !awaitingTf) {
        const [x0, y0, z0, x1, y1, z1] = bounds;
        const cx = (x0 + x1) / 2;
        const cy = (y0 + y1) / 2;
        const cz = (z0 + z1) / 2;
        const radius = Math.max(1, Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2);
        const cam = cameraRef.current;
        cam.target = [cx, cy, cz];
        cam.dist = Math.min(500, Math.max(2, radius * 3.4));
        lastFitRef.current = key;
        persistCam();
      }
      return; // 还没几何
    }
    if (awaitingTf && !urdf) return; // TF 未就绪，先等（否则会锁在原点）
    lastFitRef.current = key;
    const cam = cameraRef.current;
    const home = focusRobot.current ?? initialView;
    if (home) {
      Object.assign(cam,home);
    } else if (fixedFrameRef.current && !poseOnly) {
      // 有固定坐标系（已切到车身系）→ 默认视角 = 原点 + 整幅网格
      cam.dist = 25;
      cam.target = [0, 0, 0];
    } else {
      // 无 TF：退回内容包围盒取景（点云等场景）
      cam.dist = Math.min(500, Math.max(2, buffers.radius * 3.4));
      cam.target = [...buffers.center] as [number, number, number];
    }
    persistCam();
  };

  // ---- 覆盖线稿（C4）：选中的实例画带朝向的外框（不再只是中心小十字），原点画默认车模 ----
  const withSelectionMarkers = (buffers: SceneBuffers): SceneBuffers => {
    // 只为车模追加接触阴影。屏幕背景由渲染器单独缓存，网格开关不影响背景。
    const withEnv = appendEnvTriangles({...buffers, appearance: environmentRef.current.environment});
    const overlay = appearance.forTopic();
    const meshes = withEnv.meshes as unknown as Record<string, { opaque: { vertexData: Float32Array }; transparent: { vertexData: Float32Array } }>;
    const verts: number[] = [];
    // 选中描边：用实例自己的旋转矩阵 + 尺寸画 12 条棱的外框（黄，按主题适配）
    const selection = overlay.paint("selected", {r:1,g:1,b:.2,a:1});
    const {r:mr, g:mg, b:mb} = selection;
    // Never mark a different entity at the previous buffer index, even for the
    // first draw after a reordered update. Tracking must precede GPU submission.
    const target = linkedObject && objectRefs.current.find(linkedObject,selected[0]);
    const markers = linkedObject ? target ? [target] : [] : selected;
    for (const sel of markers) {
      const set = meshes[sel.type];
      if (!set) continue;
      const src = sel.transparent ? set.transparent.vertexData : set.opaque.vertexData;
      const o = sel.index * INSTANCE_STRIDE;
      if (src.length < o + INSTANCE_STRIDE) continue;
      if (track && target && Number.isFinite(src[o+9]) && Number.isFinite(src[o+10]) && Number.isFinite(src[o+11])) {
        cameraRef.current.target = [src[o+9],src[o+10],src[o+11]];
      }
      const r0 = [src[o], src[o + 1], src[o + 2]];
      const r1 = [src[o + 3], src[o + 4], src[o + 5]];
      const r2 = [src[o + 6], src[o + 7], src[o + 8]];
      const t = [src[o + 9], src[o + 10], src[o + 11]];
      const half = [Math.max(0.05, src[o + 12] / 2), Math.max(0.05, src[o + 13] / 2), Math.max(0.05, src[o + 14] / 2)];
      const world = (i: number, j: number, k: number): [number, number, number] => [
        r0[0] * i + r0[1] * j + r0[2] * k + t[0],
        r1[0] * i + r1[1] * j + r1[2] * k + t[1],
        r2[0] * i + r2[1] * j + r2[2] * k + t[2],
      ];
      const edge = (a: [number, number, number], b: [number, number, number]) => verts.push(a[0], a[1], a[2], mr, mg, mb, selection.a, b[0], b[1], b[2], mr, mg, mb, selection.a);
      const c = (i: number, j: number, k: number) => world(
        (i + (sel.type === "cone" ? 1 : 0)) * half[0], j * half[1],
        (k + (sel.type === "cylinder" ? 1 : 0)) * half[2],
      );
      // 底面四条 + 顶面四条 + 四条立棱
      const lo = [c(-1, -1, -1), c(1, -1, -1), c(1, 1, -1), c(-1, 1, -1)];
      const hi = [c(-1, -1, 1), c(1, -1, 1), c(1, 1, 1), c(-1, 1, 1)];
      for (let i = 0; i < 4; i++) {
        edge(lo[i], lo[(i + 1) % 4]);
        edge(hi[i], hi[(i + 1) % 4]);
        edge(lo[i], hi[i]);
      }
    }
    const endSelection = verts.length / 14;
    const ego = overlay.paint("ego", {r:.45,g:.5,b:.58,a:1});
    // 默认车模：固定系原点的车体外框（4.6×1.9×1.5 的盒 + 车头朝向标记）
    if (vis.car) {
      const {r:cr, g:cg, b:cb} = ego;
      const push = (a: number[], b: number[]) => verts.push(a[0], a[1], a[2], cr, cg, cb, ego.a, b[0], b[1], b[2], cr, cg, cb, ego.a);
      const L = 4.6, W = 1.9, H = 1.5;
      const lo = [[-L / 2, -W / 2, 0], [L / 2, -W / 2, 0], [L / 2, W / 2, 0], [-L / 2, W / 2, 0]];
      const hi = lo.map(([x, y]) => [x, y, H]);
      for (let i = 0; i < 4; i++) {
        push(lo[i], lo[(i + 1) % 4]);
        push(hi[i], hi[(i + 1) % 4]);
        push(lo[i], hi[i]);
      }
      // 车头朝向：前端两条斜线（车头在 +X）
      push([L / 2, 0, H], [L / 2 + 0.5, 0, 0.4]);
      // 车顶轮廓（座舱）：内缩矩形
      const cab = [[-1.4, -0.75, H], [0.6, -0.75, H], [0.6, 0.75, H], [-1.4, 0.75, H]];
      for (let i = 0; i < 4; i++) push(cab[i], cab[(i + 1) % 4]);
    }
    const endEgo = verts.length / 14;
    const measure = overlay.paint("measure", {r:.2,g:1,b:.8,a:1});
    // 测量标记：两点 + 连线（青绿色）
    for (const p of measurePts) {
      const h = Math.max(0.2, withEnv.radius * 0.05);
      const push = (a: number[]) => verts.push(a[0], a[1], a[2], measure.r, measure.g, measure.b, measure.a);
      push([p[0] - h, p[1], p[2]]); push([p[0] + h, p[1], p[2]]);
      push([p[0], p[1] - h, p[2]]); push([p[0], p[1] + h, p[2]]);
    }
    if (measurePts.length === 2) {
      const [a, b] = measurePts;
      verts.push(a[0], a[1], a[2], measure.r, measure.g, measure.b, measure.a, b[0], b[1], b[2], measure.r, measure.g, measure.b, measure.a);
    }
    if (verts.length === 0) return withEnv;
    const lines = withEnv.lines;
    const merged = new Float32Array(lines.vertexData.length + verts.length);
    merged.set(lines.vertexData, 0);
    merged.set(verts, lines.vertexData.length);
    const first = lines.vertexCount / 2;
    const widths = new Float32Array(merged.length / 14);
    widths.fill(1, 0, first);
    if (lines.widths) widths.set(lines.widths);
    widths.fill(selection.lineWidth, first, first + endSelection);
    widths.fill(ego.lineWidth, first + endSelection, first + endEgo);
    widths.fill(measure.lineWidth, first + endEgo);
    return {
      ...withEnv,
      lines: {
        vertexData: merged, widths,
        vertexCount: merged.length / 7,
        transparent: lines.transparent,
        transparentCount: lines.transparentCount,
      },
      // 本函数追加的线都是覆盖层（画在实体之上、不被遮挡）；以 raw buffers 为输入所以直接取追加量
      overlayLineVertices: verts.length / 7,
    };
  };

  // ---- 点击拾取：左键单击（拖拽不算）→ 最近实例；Ctrl/⌘ 多选切换 ----
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let downX = 0;
    let downY = 0;
    const onDown = (e: PointerEvent) => {
      if (e.button === 0) {
        downX = e.clientX;
        downY = e.clientY;
      }
    };
    const onUp = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 4) return; // 拖拽旋转不算选择
      const scene = sceneRefRaw.current;
      if (!scene) return;
      // 测量模式：优先吸附 14px 内的实例中心（量的是实体间距离），否则落到地面（U6）
      if (measureMode) {
        const rect0 = canvas.getBoundingClientRect();
        const aspect0 = canvas.clientWidth / Math.max(1, canvas.clientHeight);
        const px0 = e.clientX - rect0.left;
        const py0 = e.clientY - rect0.top;
        const mvp0 = buildCamera(scene, cameraRef.current, aspect0);
        if(pickCloud){
          const visible=rendererRef.current?.pointStats;
          const drawn=sceneRef.current?.points;
          const point=drawn && visible?.drawn && visible.total===drawn.vertexCount ?
            pickPoint(drawn.vertexData,mvp0,canvas.clientWidth,canvas.clientHeight,px0,py0,10,visible.indices) : undefined;
          inspectPoint(point);
          if(point)setMeasurePts(cur=>cur.length>=2?[point.xyz]:[...cur,point.xyz]);
          return;
        }
        let snap: [number, number, number] | null = null;
        let snapD = 14;
        const meshMap = scene.meshes as unknown as Record<
          string,
          { opaque: { vertexData: Float32Array; count: number }; transparent: { vertexData: Float32Array; count: number } }
        >;
        for (const type of ["cube", "sphere", "cylinder", "cone"] as const) {
          for (const bucket of [meshMap[type].opaque, meshMap[type].transparent]) {
            for (let k = 0; k < bucket.count; k++) {
              const o = k * INSTANCE_STRIDE;
              const x = bucket.vertexData[o + 9], y = bucket.vertexData[o + 10], z = bucket.vertexData[o + 11];
              const cw = mvp0[3] * x + mvp0[7] * y + mvp0[11] * z + mvp0[15];
              if (cw <= 0.001) continue;
              const sx = ((mvp0[0] * x + mvp0[4] * y + mvp0[8] * z + mvp0[12]) / cw * 0.5 + 0.5) * canvas.clientWidth;
              const sy = (1 - ((mvp0[1] * x + mvp0[5] * y + mvp0[9] * z + mvp0[13]) / cw * 0.5 + 0.5)) * canvas.clientHeight;
              const d = Math.hypot(sx - px0, sy - py0);
              if (d < snapD) {
                snapD = d;
                snap = [x, y, z];
              }
            }
          }
        }
        if (snap) {
          setMeasurePts((cur) => (cur.length >= 2 ? [snap!] : [...cur, snap!]));
          return;
        }
        const hit = screenToGround(
          scene,
          cameraRef.current,
          aspect0,
          px0,
          py0,
          canvas.clientWidth,
          canvas.clientHeight,
        );
        if (hit) setMeasurePts((cur) => (cur.length >= 2 ? [hit] : [...cur, hit]));
        return;
      }
      const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
      const mvp = buildCamera(scene, cameraRef.current, aspect);
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const part=deviceGroup && deviceLayer.current?.pick(mvp,
        2*px/canvas.clientWidth-1,1-2*py/canvas.clientHeight);
      if(part){
        choose(deviceGroup,selectedPart===part?"":part);
        setSelected([]);
        onLinkObject?.(null);
        return;
      }
      const hitJoint=pickLink(robotLayer.current.hits,mvp,
        2*px/canvas.clientWidth-1, 1-2*py/canvas.clientHeight);
      if (hitJoint) {
        robot.selectJoint(robot.session.read().selectedJoint===hitJoint ? "" : hitJoint);
        setSelected([]);
        onLinkObject?.(null);
        return;
      }
      if (robot.session.read().selectedJoint) robot.selectJoint("");
      let best: { type: PickedShape; index: number; transparent: boolean; d: number } | null = null;
      const meshes = scene.meshes as unknown as Record<
        string,
        { opaque: { vertexData: Float32Array; count: number }; transparent: { vertexData: Float32Array; count: number } }
      >;
      for (const type of ["cube", "sphere", "cylinder", "cone"] as const) {
        for (const bucket of [meshes[type].opaque, meshes[type].transparent]) {
          for (let k = 0; k < bucket.count; k++) {
            const o = k * INSTANCE_STRIDE;
            const x = bucket.vertexData[o + 9], y = bucket.vertexData[o + 10], z = bucket.vertexData[o + 11];
            const cw = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
            if (cw <= 0.001) continue;
            const cxN = (mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12]) / cw;
            const cyN = (mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13]) / cw;
            const sx = (cxN * 0.5 + 0.5) * canvas.clientWidth;
            const sy = (1 - (cyN * 0.5 + 0.5)) * canvas.clientHeight;
            const d = Math.hypot(sx - px, sy - py);
            if (d < 24 && (!best || d < best.d)) best = { type, index: k, d, transparent: bucket !== meshes[type].opaque };
          }
        }
      }
      const cur = selectionRef.current;
      const multi = e.ctrlKey || e.metaKey;
      const hit = best;
      const same = (a: typeof cur[number]) => hit && a.index === hit.index && !!a.transparent === !!hit.transparent && a.type === hit.type;
      const has = cur.some(same);
      const next = !hit ? (multi ? cur : []) : multi ? (has ? cur.filter(s => !same(s)) : [...cur, hit]) : has ? [] : [hit];
      const one = next.length === 1 ? next[0] : undefined;
      const link = one && objectRefs.current.get(one);
      linkedSelection.current = !!link;
      onLinkObject?.(link ?? null);
      setSelected(next);
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointerup", onUp);
    return () => {
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
    };
  }, [measureMode, pickCloud, onLinkObject, robot.session, canvasGen,choose,deviceGroup,selectedPart]);

  // Rebuild both overlays together. Resetting two empty selections at
  // mount must not submit two identical frames while the GPU initializes.
  useEffect(() => {
    const raw = sceneRefRaw.current;
    if (!raw) return;
    sceneRef.current = withSelectionMarkers(raw);
    const r = rendererRef.current;
    if (r) r.render(sceneRef.current, cameraRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, measurePts, track, linkedObject]);

  useEffect(() => {
    setSelected(previous => previous.length ? [] : previous);
    setMeasurePts(previous => previous.length ? [] : previous);
  }, [channelId]);

  // 调试/e2e 钩子：相机状态与投影函数（拾取断言零漂移复用）
  useEffect(() => {
    const w = window as unknown as { __xvCam?: unknown; __xvBuildCamera?: unknown };
    w.__xvCam = cameraRef.current;
    w.__xvBuildCamera = buildCamera;
  });

  useEffect(()=>{
    // Model generators are only needed for a bound device. Ignore imports
    // that complete after the panel has closed or another source has won.
    let active=true;
    if(deviceGroup) {
      setDeviceInfo({...emptyDevice,mode:"loading"});
      void import("./scene/deviceLayer").then(({DeviceLayer})=>{
        if(!active)return;
        deviceLayer.current=new DeviceLayer();
        lastSceneSigRef.current="";
        setLayerEpoch(epoch=>epoch+1);
      },()=>{
        if(active)setDeviceInfo({...emptyDevice,mode:"failed"});
      });
    }else setDeviceInfo(emptyDevice);
    lastWorld.current=undefined;
    if(deviceGroup && !urdf) {
      focusRobot.current=undefined;
      lastFitRef.current="";
    }
    lastSceneSigRef.current="";
    return ()=>{
      active=false;
      deviceLayer.current?.clear();
      deviceLayer.current=undefined;
      if(deviceGroup && !urdf)focusRobot.current=undefined;
    };
  },[ds,deviceGroup,layerKey,channelId,urdf]);
  useEffect(() => {
    if (!ds?.windowSeries || ds.continuousWindow) return;
    storeByChannel.current.clear();
    msgCache.current.clear();
    channelSceneCache.current.clear();
    lastSceneSigRef.current = "";
    cloudHistory.current = [];
  }, [ds]);
  useEffect(() => {
    rosCache.current.clear();
    cloudCache.current.clear();
    displayPaint.clear();
    cloudHistory.current = [];
    rawExport.current = () => new Float32Array();
    setLegends([]);
    lastSceneSigRef.current = "";
  }, [ds, pkgUrl, layerKey, channelId]);
  const lastSceneTime = useRef(-1);
  const pendingDevice=useRef<{info:DeviceStatus;stats?:string;modelWarning?:string}|undefined>(undefined);
  const publishDevice=(info:DeviceStatus)=>{
    setDeviceInfo(prev=>prev.mode===info.mode && prev.frame===info.frame && prev.rpm===info.rpm &&
      prev.kind===info.kind && prev.height===info.height && prev.scale===info.scale &&
      prev.synthetic===info.synthetic && prev.available===info.available && prev.attitudeMissing===info.attitudeMissing &&
      prev.ids.length===info.ids.length && prev.ids.every((id,i)=>id===info.ids[i])?prev:info);
  };
  useEffect(()=>{lastSceneSigRef.current="";cloudHistory.current=[];},[clip,cloudFile,pkgUrl,channelId,layerKey,fixedFrame,decodeLimit]);
  // The main effect and the synthetic playback listener share the same
  // timestamp, geometry cache and renderer. Direct draws never update React.
  const asyncCloud=useRef<CloudQueue|undefined>(undefined);
  const cloudHead = useRef({timeNs, dataEpoch});
  useEffect(() => { cloudHead.current = {timeNs, dataEpoch}; }, [timeNs, dataEpoch]);
  useEffect(()=>()=>{asyncCloud.current?.dispose();asyncCloud.current=undefined;},
    [ds,pkgUrl,layerKey,channelId,fixedFrame,tfKey,playing,paintKey,colorMode,colorField,clip,cloudFile,modelEpoch]);
  const drawScene=(timeNs:number,direct=false,expanded?:(ExpandedCloud & {inputs:TransformInputs}))=>{
    const deferred=Symbol();
    if (!ds) return;
    try {
      let buffers: SceneBuffers = { ...EMPTY_SCENE, lines: EMPTY_SCENE.lines, triangles: EMPTY_SCENE.triangles, texts: EMPTY_SCENE.texts };
      let pointStats = "";
      let contentKey: string | undefined;
      const frames: CloudFrame[] = [];
      const ensureFields = (frame: CloudFrame) => {
        const ref = frame.ros;
        if (!ref || ref.inspected || !ds.raw_message_bytes) return;
        const {mode} = appearance.cloudFor(frame.topic);
        if (!mode || mode === "auto" || mode === "flat") return;
        // Expand CDR metadata only for an explicit attribute request. Never
        // match an old trail against a newer live message for the same topic.
        if (ref.time !== timeNs && (ref.stamp < 0 || ds.latest_log_time?.(ref.id,ref.time) !== ref.stamp)) return;
        try {
          const bytes = ds.raw_message_bytes(ref.id, ref.time);
          frame.fields = rosCloudFields(bytes,frame.vertexData.length/7);
          ref.inspected = true;
        } catch { /* Geometry remains valid if raw field metadata is unavailable. */ }
      };
      const loadCloud = (id: number, topic: string, stamp: number, ros: boolean, multi = false) => {
        if(stamp>timeNs)throw new Error(t("scene.noMessage"));
        const key = [stamp < 0 ? timeNs : stamp, fixedFrame, !ros && playing ? decodeLimit : 0, multi, dataEpoch].join("|");
        const cache = cloudCache.current;
        const hit = cache.get(id);
        const reused = hit?.key === key && hit.inputs.matches(tfFramesRef.current) ? hit : undefined;
        if (reused) {
          if (ros) ensureFields(reused.frame);
          // Loading optional attributes can change the scan's cache footprint.
          if (reused.bytes === reused.frame.vertexData.buffer.byteLength + (reused.frame.fields?.view.byteLength ?? 0))
            return reused;
        }
        cache.delete(id);
        let frame: CloudFrame, decoded: ReturnType<typeof decodePointCloud> | undefined;
        const inputs = new TransformInputs();
        const resolve = inputs.resolver(tfFramesRef.current);
        const ready = ds.preparedCloud?.(id,timeNs);
        if (reused) {
          frame = reused.frame;
          decoded = reused.decoded;
        } else if (ready) {
          if (multi && !fixedFrame)
            throw new Error(t("scene3d.cloudTf",{frame:ready.frameId}));
          decoded = ready.decoded;
          if (fixedFrame && fixedFrame !== ready.frameId) {
            const mapped=cloudInFrame(decoded.vertexData,ready.frameId,fixedFrame,resolve);
            decoded={...decoded,...mapped,bounds:chunkBounds({...mapped,vertexCount:decoded.vertexCount})};
          }
          frame = {topic, mode:ready.mode, colorField:ready.colorField,
            vertexData:decoded.vertexData, chunks:decoded.chunks, fields:decoded.fields, range:decoded.range};
        } else if (ros) {
          frame = {topic, ros:{id,time:timeNs,stamp},
            ...readCloud(ds,id,timeNs,fixedFrame,resolve,stamp)};
          ensureFields(frame);
        } else {
          let auto:ReturnType<typeof pickColorMode>;
          if(expanded){
            decoded=expanded.decoded;auto=expanded.style;
          }else{
            const generation=seekGeneration();
            const jobKey=generation+"|"+tfVersionRef.current+"|"+key;
            if(!multi&&asyncCloud.current?.has(jobKey))throw deferred;
            const packed=ds.pointcloud_framed?.(id,timeNs);
            const m = packed ? unpackCloud(packed) : JSON.parse(ds.pointcloud_message!(id,timeNs)) as PointCloudMessage;
            const transform=needsCloudTransform(m.frameId,fixedFrame,multi);
            const mapping=transform && fixedFrame ? resolve?.(m.frameId) : undefined;
            if (transform && !mapping) throw new Error(t("scene3d.cloudTf",{frame:m.frameId}));
            if(!multi&&playing&&packed&&m.count>=100000&&typeof m.data!=="string"&&typeof Worker!=="undefined"){
              const queue=asyncCloud.current??=new CloudQueue();
              if(queue.offer({key:jobKey,job:{message:{...m,data:m.data},budget:decodeLimit,transform:mapping},
                finish:result=>{
                  if (generation !== seekGeneration() || asyncCloud.current !== queue) return;
                  const head = cloudHead.current;
                  if (head.timeNs === timeNs && (head.dataEpoch !== dataEpoch || !inputs.matches(tfFramesRef.current))) return;
                  drawScene(timeNs,direct,result && {...result, inputs});
                }}))throw deferred;
            }
            auto=pickColorMode(m.fields);
            decoded=decodePointCloud(m,{...auto,retainFields:true,maxPoints:playing?decodeLimit:undefined,
              resolveFrame:mapping?()=>mapping:undefined});
          }
          frame = {topic, ...auto, vertexData:decoded.vertexData, chunks:decoded.chunks, fields:decoded.fields, range:decoded.range};
        }
        const bytes = frame.vertexData.buffer.byteLength + (frame.fields?.view.byteLength ?? 0);
        const entry = {key, inputs:reused?.inputs ?? expanded?.inputs ?? inputs, frame, decoded, bytes};
        // Keep at most the current decoded scan per channel, within a per-panel budget.
        let total = bytes;
        for (const c of cache.values()) total += c.bytes;
        for (const [old, c] of cache) {
          if (total <= 96 * 1024 * 1024) break;
          cache.delete(old);
          total -= c.bytes;
        }
        if (bytes <= 96 * 1024 * 1024) cache.set(id, entry);
        return entry;
      };

      if (single && (isPointcloud || /pointcloud2/i.test(schemaName ?? ""))) lastSceneSigRef.current = "";
        const override=customModels && models ? models.createFrame({
          ds,channels,time:timeNs,robot,fixed:transformRoot.current || fixedFrame,tf:tfFramesRef.current,
          bindings,distance:cameraRef.current.dist,paint:bindingPaint,standalonePose:poseOnly?bound?.topic:undefined
        }):undefined;
      // A single cloud has its own decoding, field list, clipping and LOD path.
      // Overlay the new body there without forcing the multi-topic TF path.
      const cloudModels=()=>{
        if(!override)return;
        const check=override.finish(false);
        if(!direct)setWarning(check.warning);
        const layer=mergeScenes(override.extras);
        if(layer)buffers={...layer};
      };
      if (single && isPointcloud && channelId !== null) {
        cloudModels();
        objectRefs.current = new SceneLinks();
        // ---- 点云路径 ----
        const stamp = ds.latest_log_time?.(channelId,timeNs) ?? -1;
        if (stamp >= 0 && stamp <= timeNs) contentKey = `${channelId}|${stamp}`;
        const {frame, decoded} = loadCloud(channelId, bound?.topic ?? "", stamp, false);
        const pc = decoded!;
        frames.push(frame);
        const effMode = colorMode === "auto" ? frame.mode! : colorMode;
        const effField = effMode === "field" ? (colorMode === "auto" ? frame.colorField : colorField) : "";
        buffers.points = {
          vertexData: pc.vertexData,
          vertexCount: pc.vertexCount,
          chunks: pc.chunks,
        };
        if (pc.bounds) unionBounds(buffers, pc.bounds);
        const names = frame.fields?.fields ?? [];
        setFields(prev => prev.length === names.length && prev.every((v,i)=>v.name===names[i].name) ? prev : names.map(f=>({name:f.name})));
        if (channelId !== null) primaryBoundsRef.current = { center: [...buffers.center] as [number, number, number], radius: buffers.radius };
        pointStats = t("scene3d.pcStats", { pts: pc.vertexCount.toLocaleString(), dec: pc.totalCount !== pc.vertexCount ? t("scene3d.decimated", { n: pc.totalCount.toLocaleString() }) : "", mode: t(colorLabels[effMode]), field: effField ? `:${effField}` : "", chunks: pc.chunks.length, lod: "" });
        fitCamera(buffers, channelId);
        // U6 跟随：内容移动时镜头目标贴住内容中心（非自车中心系的场景才会看到效果）
        if (followRef.current && !deviceGroup) {
          cameraRef.current.target = [...buffers.center] as [number, number, number];
          persistCam();
        }
        buffers.showGrid = vis.grid;
        // U5 补遗：车模接触阴影跟随「车模」开关（环境构建读取）
        (buffers as { carShadow?: boolean }).carShadow = vis.car;
        sceneRefRaw.current = buffers;
        (window as unknown as { __xvScene?: unknown }).__xvScene = buffers;
      } else if (single && channelId !== null && schemaName && /pointcloud2/i.test(schemaName) && ds.ros_pointcloud2_framed) {
        cloudModels();
        objectRefs.current = new SceneLinks();
        const stamp = ds.latest_log_time?.(channelId,timeNs) ?? -1;
        if (stamp >= 0 && stamp <= timeNs) contentKey = `${channelId}|${stamp}`;
        const {frame} = loadCloud(channelId,bound?.topic ?? "",stamp,true);
        frames.push(frame);
        const names = frame.fields?.fields ?? [{name:"x"},{name:"y"},{name:"z"}];
        setFields(prev=>prev.length===names.length && prev.every((v,i)=>v.name===names[i].name) ? prev : names.map(f=>({name:f.name})));
        buffers.points = combinePoints([frame]);
        const count = buffers.points.vertexCount;
        const chunks = buffers.points.chunks!;
        if (count) unionBounds(buffers,chunkBounds(buffers.points));
        if (channelId !== null) primaryBoundsRef.current = { center: [...buffers.center] as [number, number, number], radius: buffers.radius };
        pointStats = t("scene3d.pc2Stats", { pts: count.toLocaleString(), chunks: chunks.length, lod: "" });
        fitCamera(buffers, channelId);
        sceneRefRaw.current = buffers;
        (window as unknown as { __xvScene?: unknown }).__xvScene = buffers;
        buffers.showGrid = vis.grid;
        auxCountRef.current = { models: 0, poses: 0 };
      } else {
        // ---- 多通道合成（Foxglove 式 topic 可见性）----
        // 每个通道按类型分派：JSON 的 SceneUpdate 走实体存储（有增删与生命周期语义），
        // ROS 标准消息走「解码 → 适配器 → 图元」（某一时刻的一帧）。最后统一合并。
        const list = layers.ids;
        // 一次性取各通道的最新 logTime：签名与下方重建循环共用，避免每个周期
        // 对同一通道查询两遍（多通道播放时的主要重复开销）。
        const logTimes = layers.entries.map(item => item ? ds.latest_log_time?.(item.channel.id, timeNs) ?? -1 : -1);
        // 输入没变就跳过整次重建（解析+合并+重传 GPU 缓冲）。
        // 播放时 timeNs 每 100ms 变一次，但场景数据未必有新消息。
        // TF 版本号也算输入：带坐标系的图元是在重建时按当时的 TF 换算的，TF 变了而场景通道
        // 没有新消息时（静态的地图、一次性的标注、切换 TF 通道），不重建的话图元会停在旧位置。
        const eligible = logTimes.map(stamp => stamp > timeNs ? -1 : stamp);
        const samples = list.join(",") + "|" + eligible.join(",");
        if (eligible.some(stamp => stamp >= 0) || urdf) contentKey = samples + "|" + (urdf ? robot.jointTime : "");
        const sig =
          samples +
          "|" +
          fixedFrame +
          "|" +
          tfVersionRef.current + "|" + transformRoot.current +
          "|" +
          visibilityKey +
          "|" +
          paintKey + "|" + (playing && layers.cloud) +
          "|" +
          modelEpoch + "|" + modelKeyPart + "|" + modelChannels.map(c=>{
            const t=ds.latest_log_time?.(c.id,timeNs);
            return t!=null && timeNs-t<=2e9 && timeNs>=t?t:-1;
          }).join(",") +
          "|" +
          (urdf ? [goalSig,robot.jointId,robot.jointTime,robotSettings.mode,robotSettings.tip,robotSettings.trail,robot.selectedJoint].join("|") : "") +
          "|" +
          dataEpoch + "|" + layerEpoch + "|" + lang +
          (deviceGroup?"|"+spatialKey+"|"+selectedPart+"|"+(timeNs-logTimes[0]>2e9):"");
        const rewind = timeNs < lastSceneTime.current;
        lastSceneTime.current = timeNs;
        const expiryDue = list.some(ch => ch !== null && (storeByChannel.current.get(ch)?.nextExpiryNs ?? Infinity) < timeNs);
        if (!rewind && !expiryDue && lastSceneSigRef.current === sig && sceneRef.current) {
          if(!direct && pendingDevice.current){
            const {info,stats,modelWarning}=pendingDevice.current;
            if(modelWarning!==undefined)setWarning(modelWarning);
            publishDevice(info);
            if(stats)setStats(stats);
            pendingDevice.current=undefined;
          }
          return;
        }
        pendingDevice.current=undefined;
        lastSceneSigRef.current = sig;
        const scenes: NonNullable<ReturnType<EntityStore["buildScene"]>>[] = [];
        const perChannel: string[] = [];
        const refs = new SceneLinks();
        let totalEntities = 0;
        let rosError = "";
        let rosChannels = 0;
        for (let li = 0; li < list.length; li++) {
          const item = layers.entries[li];
          if (!item) continue;
          const {channel, short, paint} = item;
          const chId = channel.id;
          if(isDeviceScene(channel)){
            // These are local schematics. Without an explicit transform they
            // must never be superimposed on map/TF/point-cloud coordinates.
            if(!single || channelId!==chId){
              deviceLayer.current?.clear();
              setDeviceInfo(prev=>prev.mode==="solo"?prev:{...emptyDevice,mode:"solo"});
              continue;
            }
            if(!deviceLayer.current)continue;
            const result=deviceLayer.current.build(ds,channel,timeNs,selectedPart,vis,paint,logTimes[li],spatial,channels,override?.replace);
            const info=result?.status??emptyDevice;
            if(direct){
              if(!result){lastSceneSigRef.current="";return;}
              pendingDevice.current={info};
            }else publishDevice(info);
            if(!result)continue;
            const {scene:one,target,world}=result;
            if(result.body)scenes.push(result.body);
            primaryBoundsRef.current={center:[...one.center],radius:one.radius};
            const canvas=canvasRef.current;
            const aspect=canvas?.clientHeight?canvas.clientWidth/canvas.clientHeight:1;
            if(world){
              const current=worldCamera(world,spatial.view,aspect);
              if(channel.schemaName==="traxis.pro.bimanual" && spatial.view!=="overview")current.yaw=-.26;
              const previous=lastWorld.current;
              const cam=cameraRef.current;
              focusRobot.current=current;
              if(!previous || spatial.view!==previous.view){
                if(spatial.view!=="free" || !previous && !userMovedRef.current){
                  userMovedRef.current=false;
                  Object.assign(cam,current);
                }else userMovedRef.current=true;
              }else if(spatial.view!=="free"){
                if(!userMovedRef.current)Object.assign(cam,current);
                else if(cam.target){
                  // Retain the user's orbit, zoom and pan offset across seeks.
                  const [x,y,z]=cam.target;
                  cam.target=[x+current.target[0]-previous.target[0],y+current.target[1]-previous.target[1],
                    z+current.target[2]-previous.target[2]];
                }
              }
              axis.current?.changed();
              lastWorld.current={view:spatial.view,target:[...current.target]};
            }else if(!focusRobot.current || lastWorld.current){
              lastWorld.current=undefined;
              const camera=robotCamera(result.body??one,aspect,false);
              // Upright robots need the full vertical fit, even in a wide viewport.
              if (camera) focusRobot.current = channel.schemaName === "traxis.pro.biped"
                ? {...camera, yaw: -.78, pitch: .24, dist: Math.max(1.95, camera.dist * 1.08)}
                : {...camera, yaw: -1.04, pitch: .47, dist: Math.max(1.34, camera.dist * (aspect > 1.35 ? .73 : .92))};
            }
            if(!world && focusRobot.current && target){
              focusRobot.current.target=[...target];
              if(!userMovedRef.current)cameraRef.current.target=[...target];
            }
            scenes.push(one);
            totalEntities++;
            continue;
          }
          if (/pointcloud2/i.test(channel.schemaName ?? "") && ds.ros_pointcloud2_framed) {
            try {
              if (!fixedFrame) throw new Error(t("scene3d.cloudTf",{frame:short}));
              const {frame} = loadCloud(chId,channel.topic,logTimes[li],true,true);
              if (frame.vertexData.length) frames.push(frame);
            } catch (e) { rosError ||= visualFeedback(String(e)); }
            continue;
          }
          if (item.cloud) {
            try {
              const {frame} = loadCloud(chId,channel.topic,logTimes[li],false,true);
              if (frame.vertexData.length) frames.push(frame);
            } catch (e) { rosError ||= visualFeedback(String(e)); }
            continue;
          }
          if (isRosSceneChannel(channel)) {
            rosChannels += 1;
            // Only the transforms used by this layer can invalidate its geometry.
            const logTime = logTimes[li];
            const pose = isRosPoseStamped(channel);
            if (pose && logTime > timeNs) {
              rosError ||= t("scene.noMessage");
              continue;
            }
            const ck = `ros|${logTime < 0 ? timeNs : logTime}|${fixedFrameRef.current || transformRoot.current}|${paintKey}|${visibilityKey}|${modelEpoch}|${pose && single}`;
            const hit = channelSceneCache.current.get(chId);
            let one = !override?.mapEntity && hit?.key === ck && hit.inputs.matches(tfFramesRef.current) ? hit.scene : null;
            if (!one) {
              try {
                const inputs = new TransformInputs();
                const built = prof("3D ROS 场景", () => { // i18n-ignore：prof 性能诊断标签，只进控制台，不是界面文字
                  const time = logTime < 0 ? timeNs : logTime;
                  let sample = rosCache.current.get(chId);
                  if (sample?.time !== time) {
                    const decoded = JSON.parse(ds.ros_decode_message!(chId, timeNs)) as RosDecoded;
                    if (pose && decoded.t > timeNs) throw new Error(t("scene.noMessage"));
                    sample = {time, entities:rosToEntities(decoded)};
                    rosCache.current.set(chId,sample);
                  }
                  let resolve = inputs.resolver(tfFramesRef.current);
                  if (pose) {
                    const frame = sample.entities[0]?.frame_id;
                    if (!frame) throw new Error(t("scene3d.invalidPose"));
                    const fixed = fixedFrameRef.current || transformRoot.current;
                    if (!poseFrameReady(frame, fixed, single, resolve)) throw new Error(t("scene3d.poseFrame", { frame }));
                    if (frame === fixed) resolve = undefined;
                  }
                  const entities=override?.mapEntity ? sample.entities.map(e=>override.mapEntity!(channel.topic,e as import("./scene/parse").SceneEntity)) : sample.entities;
                  return parseSceneUpdate({ entities } as never, resolve, vis, resolveModel, paint);
                });
                if (built) {
                  one = built;
                  if(!override?.mapEntity)channelSceneCache.current.set(chId, { key: ck, inputs, scene: built });
                }
              } catch (e) {
                // 该通道解不了（消息定义缺失 / 不是 .msg 文本）→ 记下原因，不影响其它通道
                rosError ||= `${short}: ${visualFeedback(String(e).replace(/^Error:\s*/, "")).slice(0, 80)}`;
              }
            }
            if (one) {
              if (chId === channelId) {
                primaryBoundsRef.current = { center: [...one.center] as [number, number, number], radius: one.radius };
              }
              refs.append(chId, one.meshes);
              scenes.push(one);
              const st = one.stats;
              perChannel.push(t("scene3d.perChanStats", { short, lines: st.lines, cubes: st.cubes, texts: st.texts }));
            }
            continue;
          }
          let store = storeByChannel.current.get(chId);
          if (!store) {
            store = new EntityStore();
            storeByChannel.current.set(chId, store);
          }
          try {
            // 消息没变就复用上次解析结果：场景里的大消息（内嵌 glb 的字节数组）
            // 单条 JSON 可达数百 KB，每帧重解析会把播放帧率拖到 40fps 以下。
            const logTime = logTimes[li];
            const cached = msgCache.current.get(chId);
            let update: unknown;
            if (cached && cached.t === logTime) {
              update = cached.update;
            } else {
              const raw = ds.raw_message_bytes
                ? ds.raw_message_bytes(chId, timeNs)
                : (() => {
                    const m = JSON.parse(ds.raw_message(chId, timeNs));
                    return Uint8Array.from(atob(m.base64), (c) => c.charCodeAt(0));
                  })();
              update = JSON.parse(new TextDecoder().decode(raw));
              msgCache.current.set(chId, { t: logTime, update });
            }
            if (rewind || logTime < store.lastAppliedLogTime) {
              store.reset();
              channelSceneCache.current.delete(chId);
            }
            store.apply(update as Parameters<typeof store.apply>[0], logTime);
            if (store.expire(timeNs)) channelSceneCache.current.delete(chId);
            // Arbitrary JSON is supported, so a topic can start carrying
            // entities later. Always apply the latest message and expiry
            // first, then omit empty geometry and retire deleted layers.
            if (!store.size()) {
              channelSceneCache.current.delete(chId);
              continue;
            }
            // 每通道场景缓存：该通道没有新消息且固定帧/主题/可见性未变时，
            // 跳过整段几何重展开（含 glb 逐顶点重变换）——全选多通道时的主要成本。
            const ck = `${store.lastAppliedLogTime}|${fixedFrameRef.current}|${paintKey}|${visibilityKey}|${modelEpoch}`;
            const hit = channelSceneCache.current.get(chId);
            let one = !override?.mapEntity && hit?.key === ck && hit.inputs.matches(tfFramesRef.current) ? hit.scene : null;
            if (!one) {
              const inputs = new TransformInputs();
              one = prof("3D buildScene", () => store.buildScene(inputs.resolver(tfFramesRef.current), vis, resolveModel, paint, override?.mapEntity ? entity=>override.mapEntity!(channel.topic,entity) : undefined));
              if (one && !override?.mapEntity) channelSceneCache.current.set(chId, { key: ck, inputs, scene: one });
            }
            if (one) {
              // 主通道（面板绑定通道）的包围盒：回中/默认视角永远以它为准，
              // 不受用户额外勾选的其它通道影响
              if (chId === channelId) {
                primaryBoundsRef.current = { center: [...one.center] as [number, number, number], radius: one.radius };
              }
              refs.append(chId, one.meshes);
              scenes.push(one);
              totalEntities += store.size();
              const st = one.stats;
              perChannel.push(t("scene3d.perChanStats", { short, lines: st.lines, cubes: st.cubes, texts: st.texts }));
            }
          } catch {
            // 该通道此刻无数据（pack 未加载/无消息）→ 跳过，不影响其它通道
          }
        }
        objectRefs.current = refs;
        lastChannelRef.current = channelId;
        const result=override?.finish(!!deviceGroup && !urdf);
        if(result){
          if(!direct)setWarning(result.warning);
          else if(pendingDevice.current)pendingDevice.current.modelWarning=result.warning;
        }
        if(override)scenes.push(...override.extras);
        if (urdf) {
          const layer=robotLayer.current;
          const one=layer.build(robot,robotMeshes,tfFramesRef.current,
            transformRoot.current || fixedFrame,vis,timeNs,goals,appearance.forTopic(channels.find(c=>c.id===robot.jointId)?.topic ?? bound?.topic),result?.hideBody);
          warnRobot(layer.missing.length ? t("scene3d.robotMissing",{name:layer.missing.slice(0,4).join(", ")}) : "");
          if (one) {
            if ((urdf.joints.length || robotFixedFrame) && (!focusRobot.current || lastFitRef.current !== `${channelId}:${fixedFrame}`)) {
              const canvas=canvasRef.current;
              const aspect=canvas?.clientHeight ? canvas.clientWidth/canvas.clientHeight : 1;
              const navigation=fixedFrame==="map" && robotFixedFrame==="map";
              const context=navigation ? scenes.find(s=>s.stats.cubes>0) : result?.hideBody ? override?.extras[0] : one;
              if (context && !layer.missing.length) {
                focusRobot.current=robotCamera(context,aspect,navigation);
                if (focusRobot.current) lastFitRef.current="";
              }
            }
            scenes.push(one);
          }
        }
        // X1：扩展的 3D 图层（沙箱里算好的实体，随播放头泵更新）
        {
          const extEntities = extLayerEntities();
          if (extEntities.length > 0) {
            try {
              const one = parseSceneUpdate({ entities: extEntities } as never, tfResolver(), vis, resolveModel, appearance.forTopic());
              if (one) scenes.push(one);
            } catch (e) {
              console.warn(`[xv-3d] 扩展图层构建失败：${String(e).slice(0, 80)}`);
            }
          }
        }
        if (!scenes.length && (frames.length || cloudFile)) scenes.push(parseSceneUpdate({entities:[]}));
        const scene = prof("3D 场景合并", () => mergeScenes(scenes)); // i18n-ignore：prof 性能诊断标签，只进控制台，不是界面文字
        if (!scene) {
          if(direct){lastSceneSigRef.current="";return;}
          // A real deletion/expiry clears old geometry but not the configured
          // grid or ego outline. Do not leave the last GPU frame on screen.
          buffers.showGrid = vis.grid;
          (buffers as { carShadow?: boolean }).carShadow = vis.car;
          sceneRefRaw.current = buffers;
          buffers.contentKey = contentKey;
          sceneRef.current = withSelectionMarkers(buffers);
          primaryBoundsRef.current = null;
          renderInfoRef.current = null;
          Object.assign(window, { __xvScene: buffers, __xvSceneRef: sceneRef.current });
          rendererRef.current?.render(sceneRef.current, { ...cameraRef.current, pointSize }, playing);
          // 一个图元都没有时，若是 ROS 消息解码失败导致的，把原因显示出来而不是笼统的「实体 0」
          setLegends(prev=>prev.length ? [] : prev);
          rawExport.current = () => new Float32Array();
          setStats(rosError ? t("scene3d.rosDecodeFail") : t("scene3d.entitiesZero"));
          setError(rosError);
          return;
        }
        // A single scene can be a cached layer. Keep combined buffers out of that cache.
        buffers = {...scene};
        for (const layer of scenes) {
          if (!layer.markerPoints.length) continue;
          frames.push({topic:layer.markerTopic,vertexData:layer.markerPoints,markerSource:layer.markerSource,marker:true});
        }
        if (frames.length) {
          buffers.points = combinePoints(frames);
          unionBounds(buffers, chunkBounds(buffers.points));
        }
        const s = scene.stats;
        auxCountRef.current = { models: s.models, poses: s.poses };
        const dropNote = scene.texts.droppedCount > 0 ? t("scene3d.dropNote", { n: scene.texts.droppedCount }) : "";
        const chNote = list.length > 1 ? t("scene3d.chNote", { n: list.length }) : "";
        // 只有 ROS 消息时没有 SceneUpdate 实体可数：不再写「实体 0」误导人
        const head =
          totalEntities > 0
            ? t("scene3d.headEntities", { n: totalEntities, ch: chNote })
            : list.length > 1
              ? t("scene3d.headChannels", { n: list.length })
              : "";
        // J4：URDF 模型信息（链接数 / 视觉图元数）
        let urdfNote = "";
        if (urdf) {
          const nv = urdf.links.reduce((a, l) => a + l.visuals.length, 0);
          urdfNote = t("scene3d.urdfCount", {links:urdf.links.length, visuals:nv});
        } else if (urdfError) {
          urdfNote = t("scene3d.urdfFail", { err: urdfError });
        }
        // 坐标系不在 TF 树里的图元：按原样画了，位置多半是错的——说出来
        const lost = scene.unresolvedFrames ?? [];
        const lostNote = lost.length
          ? t("scene3d.unresolvedFrames", {
              n: lost.reduce((acc, [, c]) => acc + c, 0),
              frames: lost.slice(0, 3).map(([id]) => id).join(t("common.listSep")),
              more: lost.length > 3 ? " …" : "",
            })
          : "";
        pointStats =
          t("scene3d.sceneStats", { head, lines: s.lines, linePoints: s.linePoints, cubes: s.cubes, spheres: s.spheres, cylinders: s.cylinders, arrows: s.arrows, triangles: s.triangles, triPoints: s.trianglesPoints, texts: s.texts, poses: s.poses, models: s.models > 0 ? t("scene3d.statModels", { n: s.models }) : "", drop: dropNote, urdf: urdfNote }) +
          (buffers.points ? t("scene3d.statPoints", { n: buffers.points.vertexCount }) : "") +
          (rosChannels ? t("scene3d.rosMsg", { n: rosChannels }) : "") +
          // ROS 通道即使只有一个也显示逐通道明细：合并统计里看不出每条消息贡献了什么
          (list.length > 1 || rosChannels ? ` · ${perChannel.join(" | ")}` : "") +
          (rosError ? t("scene3d.decodeFail", { err: rosError }) : "") +
          lostNote;
        fitCamera(buffers, channelId);
        // U6 跟随：内容移动时镜头目标贴住内容中心（非自车中心系的场景才会看到效果）
        if (followRef.current && !deviceGroup) {
          cameraRef.current.target = [...buffers.center] as [number, number, number];
          persistCam();
        }
        buffers.showGrid = vis.grid;
        // U5 补遗：车模接触阴影跟随「车模」开关（环境构建读取）
        (buffers as { carShadow?: boolean }).carShadow = vis.car;
        sceneRefRaw.current = buffers;
        (window as unknown as { __xvScene?: unknown }).__xvScene = buffers;
      }
      let scans = frames;
      if (frames.length && clip.frames > 1) {
        const now = channelId == null ? timeNs : ds.latest_log_time?.(channelId,timeNs) ?? timeNs;
        const ring = cloudHistory.current, key = String(channelId) + ":" + fixedFrame;
        const last = ring.at(-1);
        if (last && (last.key !== key || last.time > now || now-last.time > 1e9)) ring.length = 0;
        if (ring.at(-1)?.time === now) ring.pop();
        const bytes = frames.reduce((n,v) => n + v.vertexData.buffer.byteLength + (v.fields?.view.byteLength ?? 0), 0);
        ring.push({key,time:now,frames,bytes});
        while (ring.length > 1 && (ring.length > clip.frames || ring.reduce((n,v)=>n+v.bytes,0)>7*4*1500000)) ring.shift();
        scans = ring.flatMap(v=>v.frames);
      }
      if (cloudFile) scans = [...scans, {vertexData:cloudFile}];
      const crop = (p:Float32Array) => cropCloud(p,clip.lo===""?-Infinity:+clip.lo,clip.hi===""?Infinity:+clip.hi,+clip.radius);
      // Export uses the original colors, including clipped and accumulated scans.
      rawExport.current = () => joinVertices(scans.map(v=>crop(v.markerSource ?? v.vertexData)));
      const keys = new Map<string,CloudLegend>();
      const filtered = !!(cloudFile || clip.frames>1 || clip.lo || clip.hi || clip.radius);
      const streaming = playing && !filtered && scans.length === 1 && !!scans[0].ros;
      if (!streaming) displayPaint.clear();
      if (scans.length) {
        const parts = scans.map(frame => {
          const cached = painted.current.get(frame);
          let part: PaintedCloud;
          if (cached?.key === paintKey && (!cached.display ||
            (streaming && cached.result.vertexData === sceneRef.current?.points?.vertexData))) part = cached.result;
          else {
            ensureFields(frame);
            part = paintCloud(frame,appearance.cloudFor(frame.topic),
              streaming ? displayPaint : undefined,sceneRef.current?.points?.vertexData);
            painted.current.set(frame,{key:paintKey,result:part,display:streaming});
          }
          if (part.legend) keys.set(part.legend.topic ?? "",part.legend);
          const vertexData = crop(part.vertexData);
          return {vertexData, size:part.size, chunks:vertexData === part.vertexData ? frame.chunks : undefined};
        });
        if (!filtered && buffers.points && parts.length===1) {
          buffers.points = {...buffers.points, vertexData:parts[0].vertexData};
        } else if (filtered || parts.some((p,i)=>p.vertexData!==scans[i].vertexData)) {
          buffers.points = combinePoints(parts);
        }
        if (buffers.points && parts.some(p=>p.size != null && p.size !== pointSize)) {
          const sizes = new Float32Array(buffers.points.vertexCount);
          let start = 0;
          for (const part of parts) {
            const end = start + part.vertexData.length/7;
            if (part.size) sizes.fill(part.size,start,end);
            start = end;
          }
          buffers.points.sizes = sizes;
        }
        if (filtered && buffers.points) {
          if (buffers.points.vertexCount) unionBounds(buffers,chunkBounds(buffers.points));
          pointStats += t("scene3d.statPoints",{n:buffers.points.vertexCount});
        }
      }
      const nextLegends = [...keys.values()];
      if(!direct)setLegends(prev => !prev.length && !nextLegends.length || JSON.stringify(prev)===JSON.stringify(nextLegends) ? prev : nextLegends);
      if (buffers.points) buffers.points.budget = renderLimit;
      buffers.contentKey = contentKey;
      sceneRef.current = withSelectionMarkers(buffers);
      {
        // 统计直接从渲染缓冲读取（与后端无关，点云/ROS/SceneUpdate 三条路径统一）
        const inst = (set: { opaque: { count: number }; transparent: { count: number } }) =>
          set.opaque.count + set.transparent.count;
        const totalPoints = buffers.points?.vertexCount ?? 0;
        renderInfoRef.current = {
          entities: [...storeByChannel.current.values()].reduce((a, st) => a + st.size(), 0),
          channels: (sceneChannels && sceneChannels.length > 0 ? sceneChannels : [channelId]).filter((x) => x !== null).length,
          lines: Math.floor(buffers.lines.vertexCount / 2), // 线段数（line-list 每段 2 顶点）
          linePoints: buffers.lines.vertexCount,
          cubes: inst(buffers.meshes.cube),
          spheres: inst(buffers.meshes.sphere),
          cylinders: inst(buffers.meshes.cylinder),
          arrows: inst(buffers.meshes.cone),
          triangles: Math.floor(buffers.triangles.vertexCount / 3), // 三角面数
          trianglePoints: buffers.triangles.vertexCount,
          texts: buffers.texts.labels.length,
          models: auxCountRef.current.models,
          poses: auxCountRef.current.poses,
          points: totalPoints,
          // Camera-only redraws can change the visible set between messages.
          get pointsDrawn() { return rendererRef.current?.pointStats?.drawn ?? totalPoints; },
          radius: buffers.radius,
        };
      }
      if(!direct)setError("");
      if (pendingHomeRef.current) {
        pendingHomeRef.current = false;
        applyHomeView(); // 回中/初始：固定原点 + 网格距离
      }
      const r = rendererRef.current;
      if (r) {
        if (buffers.texts.labels.length > 0) r.setTextAtlas(buffers.texts.labels);
        (window as unknown as { __xvCamera?: unknown }).__xvCamera = { ...cameraRef.current };
        // 渲染带标记/车模的版本（sceneRef = withSelectionMarkers(buffers)）——
        // 与 init/ResizeObserver 的渲染目标一致；渲染裸 buffers 会让每次重建
        // 把车模/选中框从画布上抹掉（暂停状态下要等下一次 resize 才回得来）
        (window as unknown as { __xvSceneRef?: unknown }).__xvSceneRef = sceneRef.current;
        prof("3D render", () => r.render(sceneRef.current ?? buffers, { ...cameraRef.current, pointSize }, playing));
        const lod = r.pointStats;
        if (lod && lod.drawn < lod.total) {
          pointStats += t("scene3d.lodNote", {drawn: lod.drawn.toLocaleString(), total: lod.total.toLocaleString()});
        }
      }
      const renderedStats = t("scene3d.statsRadius", {stats: pointStats, r: buffers.radius.toFixed(1)});
      if (!direct) setStats(renderedStats);
      else if (pendingDevice.current) pendingDevice.current.stats = renderedStats;
    } catch (e) {
      if(e===deferred)return;
      if(direct){lastSceneSigRef.current="";pendingDevice.current=undefined;return;}
      setStats("");
      setError(String(e).replace("Error:", "").trim().slice(0, 120));
    }
  };
  // Only a primary, standalone in-memory demo can use the global clock.
  // Comparison panes may have a time offset. Keep them on their own timestamps.
  const liveDevice=!!(playing && deviceGroup && controls && deviceInfo.synthetic && !urdf &&
    !cloudFile && !isPointcloud && ds && "decodedAt" in ds &&
    (!sceneChannels?.length || (sceneChannels.length===1 && sceneChannels[0]===channelId)));
  useEffect(()=>{
    const live=liveDevice && !extLayerEntities().length;
    drawScene(live?getPlayheadValue():timeNs);
    if(!live)return;
    return subscribePlayhead(ns=>{
      if(rendererRef.current && deviceLayer.current && !document.hidden)drawScene(ns,true);
    });
  }, [liveDevice, poseOnly, bindingPaint, modelKeyPart, ds, clip, cloudFile, channelId, layers, timeNs, playing, isPointcloud, colorMode, colorField, pointSize, visibilityKey, modelEpoch, paintKey, fixedFrame, tfKey, robot.positions, robot.jointId, robotSettings, robotMeshes, goals, layerEpoch, urdf, dataEpoch,deviceGroup,selectedPart,lang,spatialKey]);

  // Resolve by channel and entity identity after every rebuild, including paused seeks.
  useEffect(() => {
    if (!linkedObject) {
      if (track) trackID(false);
      if (!linkedSelection.current) return;
    }
    const hit = linkedObject && objectRefs.current.find(linkedObject,selected[0]);
    linkedSelection.current = !!hit;
    if (!hit) {
      if (selected.length) setSelected([]);
    } else if (selected.length !== 1 || hit !== selected[0]) {
      setSelected([hit]);
    }
  }, [linkedObject, track, timeNs, channelId, tfKey, selected, visibilityKey, paintKey, dataEpoch, layers, layerEpoch, modelKeyPart, fixedFrame]);

  // U6 对象检查器：selected 变化 → 读实例记录（平移/尺寸/颜色来自实例缓冲，与渲染同源）
  useEffect(() => {
    if (selected.length !== 1) {
      setInspector(null);
      return;
    }
    const scene = sceneRefRaw.current;
    if (!scene) { setInspector(null); return; }
    const sel = selected[0];
    const meshMap = scene.meshes as unknown as Record<
      string,
      { opaque: { vertexData: Float32Array; count: number }; transparent: { vertexData: Float32Array; count: number } }
    >;
    const set = meshMap[sel.type];
    if (!set) return;
    const src = sel.transparent ? set.transparent.vertexData : set.opaque.vertexData;
    const o = sel.index * INSTANCE_STRIDE;
    if (src.length < o + 20) { setInspector(null); return; }
    const rgb = src[o + 15], g = src[o + 16], b = src[o + 17];
    const hex = "#" + [rgb, g, b].map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("");
    setInspector({
      type: sel.type,
      index: sel.index,
      size: [src[o + 12], src[o + 13], src[o + 14]],
      pos: [src[o + 9], src[o + 10], src[o + 11]],
      color: hex,
      alpha: src[o + 18],
    });
  }, [selected, timeNs, tfKey, paintKey, dataEpoch, layers, layerEpoch, modelKeyPart, fixedFrame]);

  /** 回中：恢复默认朝向，并把镜头重新对准当前场景内容（不是跳到固定原点）。 */
  /** 回中/初始视角目标：切到车身系（如有），镜头对准固定系原点（主车 + 20×20 网格）。
   *  与勾选了哪些场景通道、内容包围盒完全无关——纯确定性视角。 */
  const pendingHomeRef = useRef(false);
  const applyHomeView = () => {
    const cam = cameraRef.current;
    cam.yaw = 0.8;
    cam.pitch = 0.6;
    cam.mode2D = mode2D;
    // 网格 20×20（half=10m）→ 距离 25m 恰好整幅网格入画
    cam.dist = 25;
    cam.target = [0,0,0];
    const home = focusRobot.current ?? initialView;
    if (home) Object.assign(cam,home);
    else if (poseOnly && primaryBoundsRef.current) {
      cam.target = [...primaryBoundsRef.current.center];
      cam.dist = Math.max(2, primaryBoundsRef.current.radius * 3.4);
    }
    userMovedRef.current = false;
    lastFitRef.current = `${channelId}:${fixedFrameRef.current}`;
    persistCam();
  };
  applyHomeViewRef.current = applyHomeView;
  const resetCamera = () => {
    // 如果 TF 可用且当前不是车身系 → 先切车身系（场景会随 fixedFrame 重建，
    // 重建完成后由 pendingHome 标记套用默认视角）
    const pref = tfInfo?.frames.find((f) => /^(body|base_link|base_footprint|ego_?vehicle|vehicle|base)$/i.test(f));
    pendingHomeRef.current = true;
    if (!robotFixedFrame && pref && fixedFrameRef.current !== pref) {
      autoFixed.current = false;
      fixedFrameRef.current = pref;
      setFixedFrame(pref);
      return; // 场景 effect 重建后套用视角
    }
    applyHomeView();
    const r = rendererRef.current;
    const scene = sceneRef.current;
    if (r && scene) r.render(scene, cameraRef.current);
    (window as unknown as { __xvCamera?: unknown }).__xvCamera = { ...cameraRef.current };
  };

  const tfOptions = useMemo(()=>tfChannelOptions(channels),[channels]);
  const tfStream = tfOptions.find(c => String(c.id) === tfSelection.value);
  const streamLabel = tfSelection.isAll
    ? t("scene3d.tfAllChannels", { n: tfSelection.count })
    : tfStream?.topic ?? t("panel.imageOff");
  const selectionLabel = selected.length ? t("scene3d.selectedCount", {
    n: selected.length,
    items: selected.length === 1 && linkedSelection.current && linkedObject
      ? linkedObject.id
      : selected.map(s => t(`scene3d.${s.type}`) + " #" + s.index).join(t("common.listSep")),
  }) : "";
  const tfNotice = tfError === "missing" ? t("tf.noData") :
    tfError ? t("scene3d.tfDead", { err: visualFeedback(tfError) }) : tfInfo?.warnings.map(visualFeedback).join(t("scene3d.warnSep"));
  const endMeasurement = () => {
    setMeasureMode(false);
    setMeasurePts([]);
    snapToCloud(false);
    inspectPoint(undefined);
  };
  const closeCloud = () => {
    showCloud(false);
    if (document.activeElement?.closest(".xv-cloud-tools")) {
      analysisTools.current?.querySelector<HTMLButtonElement>("[data-cloud-toggle]")?.focus();
    }
  };
  const closeRobot = () => {
    showRobot(false);
    analysisTools.current?.querySelector<HTMLButtonElement>("[data-robot-toggle]")?.focus();
  };
  const changeProjection = (top: boolean) => {
    cameraRef.current.mode2D = top;
    setMode2D(top);
    persistCam();
  };
  return (
    <div
      className="xv-scene"
      data-scene-theme={appearance.environment.mode}
      data-scene-preset={appearance.preset}
      data-scene-background={appearance.environment.backdrop}
      data-scene-point-limit={renderLimit}
      data-scene-stats={stats}
      data-model-source-active={primary.source} data-model-id={primary.model} data-robot-name={urdf?.name}
      data-robot-joint={robot.selectedJoint || undefined}
      data-scene-backend={backendLabel}
      data-media-software={softwareRenderer}
      data-media-fallback={sceneFallback}
      data-scene-points={sceneRefRaw.current?.points?.vertexCount ?? 0}
      data-scene-selected={selected.length}
      onKeyDown={e => {
        if (e.key !== "Escape" || e.defaultPrevented || e.target instanceof HTMLSelectElement) return;
        if (measureMode) endMeasurement();
        else if (robotTools) closeRobot();
        else if (cloudTools) {
          closeCloud();
        } else if (inspector || (linkedObject && track)) {
          setSelected([]);
          onLinkObject?.(null);
        } else if (showInfo) toggleShowInfo();
        else return;
        e.stopPropagation();
      }}
    >
      <div className="xv-scene-bar">
        <div className="xv-scene-sources" role="group" aria-label={t("scene3d.sources")}>
          <ScenePicker searchable className="xv-scene-topic" icon="layers"
            display={bound?.topic.split("/").pop() || t("scene3d.pickSceneChannel")}
            aria-label={t("scene3d.sceneChannelTitle")}
            title={[t("scene3d.sceneChannelTitle"), bound?.topic, bound?.schemaName].filter(Boolean).join(" · ")}
            data-scene-channel value={channelId ?? ""}
            onChange={e => {
              const id = e.target.value === "" ? null : Number(e.target.value);
              setChannelId(id);
              onTopicSolo?.(id);
            }}>
            <option value="">{t("scene3d.pickSceneChannel")}</option>
            {sceneOptions.map(c => (
              <option key={c.id} value={c.id} data-topic={c.topic} data-schema={c.schemaName}>
                {c.topic.split("/").pop()}{c.schemaName ? " · " + c.schemaName : ""}
              </option>
            ))}
          </ScenePicker>
          <div className="xv-scene-transform" role="group" aria-label={t("scene3d.tfStreamTitle")}>
            <ScenePicker searchable icon="frames" className="xv-scene-stream" display={tfSelection.isAll ? t("scene3d.tfCount", { n: tfSelection.count }) : tfStream?.topic.split("/").pop() || "TF " + t("panel.imageOff")}
              aria-label={t("scene3d.tfStreamTitle")} title={t("scene3d.tfStreamTitle") + " · " + streamLabel}
              data-tf-channel value={tfSelection.value} onChange={e => tfSelection.set(e.target.value)}>
              <option value="off">{t("panel.imageOff")}</option>
              {tfSelection.count > 1 && <option value="all">{t("scene3d.tfAllChannels", { n: tfSelection.count })}</option>}
              {tfOptions.map(c => <option key={c.id} value={c.id} data-topic={c.topic} data-schema={c.schemaName}>TF {c.topic.split("/").pop()}</option>)}
            </ScenePicker>
            <ScenePicker disabled={!tfInfo?.frames.length} className="xv-scene-frame" display={"TF:" + (tfInfo?.fixed || fixedFrame || "—")}
                title={t("scene3d.fixedFrameTitle") + " · " + (tfInfo?.fixed || fixedFrame || "—")} aria-label={t("scene3d.fixedFrameTitle")}
                data-fixed-frame value={fixedFrame} onChange={e => {
                  autoFixed.current = false;
                  fixedFrameRef.current = e.target.value;
                  setFixedFrame(e.target.value);
                }}>
                {tfInfo?.frames.map(f => <option key={f} value={f}>{f}</option>)}
            </ScenePicker>
            <span className="xv-scene-tf-notice" data-muted={!tfNotice || undefined} title={tfNotice} role="status" aria-label={tfNotice}>
              <Icon name="warning" size={13} /><span>{tfNotice}</span>
            </span>
          </div>
        </div>
        <div className="xv-scene-view" role="group" aria-label={t("scene3d.view")}>
          <div className="xv-scene-modes">
            <Button size="sm" variant="ghost" active={!mode2D} aria-pressed={!mode2D}
              title={t("scene3d.title3d")} aria-label={t("scene.perspective")} onClick={() => changeProjection(false)}>3D</Button>
            <Button size="sm" variant="ghost" active={mode2D} aria-pressed={mode2D}
              title={t("scene3d.title2d")} aria-label={t("scene3d.view2d")} onClick={() => changeProjection(true)}>2D</Button>
          </div>
          <ScenePicker className="xv-scene-preset" icon="cube" display={t("scene3d.view")} defaultValue=""
            onChange={e => {
              const action = e.target.value;
              if (action === "save") savePreset(structuredClone(cameraRef.current));
              else if (action === "restore" && preset) {
                cameraRef.current = {...structuredClone(preset), ...{pointSize}};
                setMode2D(preset.mode2D);
                userMovedRef.current = true;
                persistCam();
                if (sceneRef.current) rendererRef.current?.render(sceneRef.current, cameraRef.current);
              } else if (action) applyPreset(action);
              e.target.value = "";
            }}
            title={t("scene3d.presetTitle")} aria-label={t("scene3d.viewPresetAria")} data-view-preset>
            <option value="">{t("scene3d.presetPlaceholder")}</option>
            <option value="front">{t("scene3d.viewFront")}</option>
            <option value="rear">{t("scene3d.viewRear")}</option>
            <option value="left">{t("scene3d.viewLeft")}</option>
            <option value="right">{t("scene3d.viewRight")}</option>
            <option value="top">{t("scene3d.viewTop")}</option>
            <option value="iso">{t("scene3d.viewIso")}</option>
            <optgroup label={t("scene3d.navigation")}>
              <option value="save">{t("lab.savePose")}</option>
              <option value="restore" disabled={!preset}>{t("lab.restorePose")}</option>
            </optgroup>
          </ScenePicker>
        </div>
      </div>
      <canvas key={canvasGen} ref={canvasRef} className="xv-scene-canvas" data-measuring={measureMode} tabIndex={-1} />
      {!customModels && !urdf && channelId == null && !sceneChannels?.length && (
        <div className="xv-scene-empty">
          <EmptyState icon="cube" title={t("scene3d.noChannelTitle")} hint={t("scene3d.noChannelHint")} />
        </div>
      )}
      <div className="xv-scene-hud">
        <div className="xv-scene-rail">
          <div role="group" aria-label={t("scene3d.navigation")}>
            <SceneTool icon="target" label={t("scene.recenter")} onClick={resetCamera} title={t("scene3d.homeTitle")} />
            <SceneTool icon="follow" label={t("plot.follow")} title={t("scene3d.followTitle")}
              active={deviceGroup?spatial.view==="follow":follow} aria-pressed={deviceGroup?spatial.view==="follow":follow}
              disabled={!!deviceGroup && !deviceInfo.kind} onClick={() => {
                if(deviceGroup){
                  changeSpatial({...spatial,view:spatial.view==="follow"?"free":"follow"});
                  return;
                }
                setFollow(!follow);
                if (!follow && sceneRef.current) {
                  cameraRef.current.target = [...sceneRef.current.center] as [number, number, number];
                  persistCam();
                  rendererRef.current?.render(sceneRef.current, cameraRef.current);
                }
              }} />
            {!comparisonCamera && <SceneTool icon="sync" label={t("scene3d.syncView")} title={t("scene3d.syncTitle")}
              active={camSync} aria-pressed={camSync} onClick={() => {
                setCamSync(!camSync);
                setCameraSync(!camSync);
              }} />}
            <SceneTool icon="ground-grid" label={t("settings.visGrid")} data-scene-grid
              active={vis.grid} aria-pressed={vis.grid} onClick={() => onGridChange(!vis.grid)} />
          </div>
          <div ref={analysisTools} role="group" aria-label={t("scene3d.analysis")}>
            <SceneTool icon="ruler" label={t("scene.measure")} title={t("scene3d.measureTitle")}
              active={measureMode && !pickCloud} aria-pressed={measureMode && !pickCloud} onClick={() => {
                endMeasurement();
                if (!measureMode || pickCloud) { setMeasureMode(true); closeCloud(); }
              }} />
            <SceneTool icon="cloud-points" label={t("lab.cloud")} title={t("lab.cloud")} data-cloud-toggle
              active={cloudTools} aria-expanded={cloudTools} onClick={() => {showRobot(false); cloudTools ? closeCloud() : showCloud(true);}} />
            <SceneTool icon="cube" label={modelTitle()} title={modelTitle()} data-robot-toggle data-model-toggle
              active={robotTools} aria-expanded={robotTools} onClick={()=>{
                closeCloud();
                showRobot(!robotTools);
              }}/>
          </div>
          <div role="group" aria-label={t("scene.info")}>
            <SceneTool icon="activity" label={t("scene.info")} title={t("scene3d.infoTitle")}
              active={showInfo} aria-pressed={showInfo} onClick={toggleShowInfo} />
          </div>
        </div>
        <div className="xv-scene-overlays">
          {deviceGroup && <SpatialControls options={spatial} change={changeSpatial} info={deviceInfo}/>}
          {(deviceGroup || deviceInfo.mode==="solo") && <div className="xv-canvas-note xv-device-status" data-device-scene={deviceInfo.mode}>
            {!flightPosition && <select className="xv-select" aria-label={devicePickLabel}
              disabled={!deviceInfo.ids.length} value={deviceInfo.ids.includes(selectedPart)?selectedPart:""}
              onChange={e=>choose(deviceGroup,e.target.value)}>
              <option value="">{devicePickLabel}</option>
              {deviceInfo.ids.map(id=><option key={id} value={id}>
                {bound?.schemaName==="traxis.pro.motorcycle" && (id==="front"||id==="rear")
                  ? t(id==="front"?"scene3d.frontWheel":"scene3d.rearWheel") : id}
              </option>)}
            </select>}
            {deviceInfo.rpm!=null && <b>{Math.round(deviceInfo.rpm)} rpm · </b>}
            {deviceInfo.kind ? <>
              <span>{deviceInfo.synthetic?t("scene3d.syntheticWorld"):deviceInfo.frame}</span>
              {deviceInfo.height!=null && <b title={t("scene3d.localHeight")}>{deviceInfo.height.toFixed(1)} m</b>}
              {(deviceInfo.scale??1)>1 && <strong title={t("scene3d.modelNote")}>{t("scene3d.modelScale",{n:deviceInfo.scale!})}</strong>}
              {deviceInfo.attitudeMissing && <span>{t("scene3d.flightFix")}</span>}
            </>:t(({robot:"scene3d.deviceFeet",road:"scene3d.deviceRoad",attitude:"scene3d.deviceAttitude",heading:"scene3d.deviceHeading",
              loading:"app.loading",failed:"scene3d.modelLoadError",missing:flightPosition?"scene3d.missingWorld":"scene3d.deviceMissing",solo:"scene3d.deviceSolo"} as const)[deviceInfo.mode],{frame:deviceInfo.frame})}
          </div>}
          {robotTools && <Suspense fallback={<span className="xv-canvas-note">{modelMessage("loading")}</span>}>
            <ModelControls bindings={bindings} close={closeRobot} warning={modelWarning}
              frames={tfInfo?.frames??[]} jointNames={Array.from(robot.positions.keys())}
              jointTopics={channels.filter(isJoint).map(c=>c.topic)}
              poseTopics={channels.filter(c=>/PoseStamped|Odometry|TransformStamped/.test(c.schemaName??"") || c.encoding==="json").map(c=>c.topic)}
              sceneTopics={sceneOptions.map(c=>c.topic)}
              recorded={<RobotControls robot={robot} channels={channels}/>}
              onChange={next=>{if(controls)controls.set("models",next);else saveBindings(next);}} />
          </Suspense>}
          {!robotTools && modelWarning && <span role="status" className="xv-canvas-note" data-model-warning>{modelWarning}</span>}
          {!robotTools && !urdf && !urdfError && bound && isRobotInput(bound) && robotSettings.source!=="off" &&
            <Button size="sm" icon="box" onClick={()=>showRobot(true)}>{t("scene3d.robotEmpty")}</Button>}
          {urdfError && <ErrorNote>{t("scene3d.urdfFail",{err:urdfError})}</ErrorNote>}
          {meshWarning && <ErrorNote>{meshWarning}</ErrorNote>}
          {robotWarning && <ErrorNote>{robotWarning}</ErrorNote>}
          {robot.selectedJoint && !robotTools && <span className="xv-canvas-note">{t("scene3d.robotSelected",{name:robot.selectedJoint})}</span>}
          {error && <ErrorNote>{visualFeedback(error)}</ErrorNote>}
          {measureMode && (
            <div className="xv-scene-distance">
              <Icon name={pickCloud ? "cloud-points" : "ruler"} size={14} />
              <span className="xv-canvas-note" role="status">
                {measurePts.length === 2 ? distance3(measurePts[0], measurePts[1]).toFixed(2) + "m" :
                  measurePts.length ? t("scene3d.pickSecond") : t("scene3d.pickFirst")}
              </span>
              {picked && <code data-picked-point>#{picked.index} · XYZ {picked.xyz.map(n => n.toFixed(3)).join(", ")} · RGB {picked.rgb.map(n => Math.round(n*255)).join(" ")}</code>}
              <Button size="sm" icon="close" variant="ghost" title={t("scene3d.endMeasure")}
                aria-label={t("scene3d.endMeasure")} onClick={endMeasurement}/>
            </div>
          )}
          {selectionLabel && !inspector && <span className="xv-canvas-note">{selectionLabel}</span>}
          {!robotTools && !measureMode && legends.map(({topic, field, range, palette}) => {
            const name = field === "<distance>" ? t("scene3d.distanceField") : field;
            const title = [topic || cloudName, name].filter(Boolean).join(" · ");
            const short = (n:number) => Number(n.toPrecision(4));
            return <span className="xv-canvas-note xv-cloud-legend" key={topic ?? ""} title={title} data-cloud-legend={field}>
              {range ? <>
                <b>{legends.length > 1 ? title : name}</b>
                {short(range[0])}
                <i aria-hidden="true" style={{backgroundImage:legendGradient(palette)}}/>
                {short(range[1])}
              </> : t("scene3d.noScalar",{name:title})}
            </span>;
          })}
          {cloudTools && (
            <aside className="xv-cloud-tools" aria-label={t("lab.cloud")}>
              <header>
                <strong>{t("lab.cloud")}</strong>
                <Button size="sm" variant="ghost" icon="close" title={t("scene3d.hideCloud")}
                  aria-label={t("scene3d.hideCloud")} onClick={closeCloud}/>
              </header>
              <section>
                <div className="xv-scene-actions">
                  <Button size="sm" icon="ruler" active={pickCloud && measureMode} aria-pressed={pickCloud && measureMode}
                    onClick={() => {
                      endMeasurement();
                      if (!pickCloud || !measureMode) {
                        snapToCloud(true);
                        setMeasureMode(true);
                        closeCloud();
                      }
                    }}>{t("lab.snap")}</Button>
                </div>
              </section>
              {(isPointcloud || isRosCloud) && <section>
                <strong>{t("scene3d.appearance")}</strong>
                <label>{t("scene3d.colorModeTitle")}
                  <select disabled={primaryCloud.original} value={colorMode} onChange={e => setCloud({mode:e.target.value as PointColorMode | "auto"})}
                    className="xv-select" title={t("scene3d.colorModeTitle")}>
                    {(Object.keys(colorLabels) as (keyof typeof colorLabels)[]).map(mode=>
                      <option key={mode} value={mode}>{t(colorLabels[mode])}</option>)}
                  </select>
                </label>
                {colorMode === "field" && <label>{t("scene3d.colorFieldTitle")}
                  <select value={colorField} onChange={e => setCloud({field:e.target.value})} className="xv-select" title={t("scene3d.colorFieldTitle")}>
                    {Array.from(new Set([...fields.map(f=>f.name),colorField,"<distance>"]),name=>({name})).map(f => (
                      <option key={f.name} value={f.name}>{f.name === "<distance>" ? t("scene3d.distanceField") : f.name || t("scene3d.fieldPlaceholder")}</option>
                    ))}
                  </select>
                </label>}
                <label>{t("scene3d.pointSizeTitle")}
                  <input type="range" min={1} max={12} step={1} disabled={primaryCloud.original} value={primaryCloud.size ?? pointSize}
                    onChange={e => setCloud({size:Number(e.target.value)})} title={t("scene3d.pointSizeTitle")} />
                  <output>{primaryCloud.size ?? pointSize}</output>
                </label>
              </section>}
              <section>
                <strong>{t("scene3d.clip")}</strong>
                <div className="xv-scene-crop">
                  {(["lo","hi","radius"] as const).map(k =>
                    <label key={k}>{t(cropLabels[k])}
                      <input type="number" className="xv-input" step="any" value={clip[k]} onChange={e => setClip({...clip, [k]:e.target.value})}/>
                    </label>)}
                </div>
                <label>{t("lab.stack")}
                  <select className="xv-select" value={clip.frames} onChange={e => setClip({...clip, frames:+e.target.value})}>
                    {[1,2,4,8,16].map(v => <option key={v}>{v}</option>)}
                  </select>
                </label>
                <small>{t("lab.stackHint")}</small>
              </section>
              <section>
                <strong>{t("scene3d.files")}</strong>
                <Button size="sm" icon="folder-open" onClick={() => cloudInput.current?.click()}>{t("lab.localCloud")}</Button>
                <input ref={cloudInput} type="file" hidden aria-label={t("lab.localCloud")} accept=".pcd,.ply" onChange={async e => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    e.target.value = "";
                    const request = ++cloudRequest.current;
                    try {
                      if (file.size > 64*1024*1024) throw new CloudImportError("scene3d.cloudLimit");
                      const data = await file.text();
                      if (request !== cloudRequest.current) return;
                      attachCloud(importCloud(data));
                      setCloudName(file.name);
                      setCloudError("");
                    } catch (err) {
                      if (request === cloudRequest.current) setCloudError(err instanceof CloudImportError ? err : String(err));
                    }
                  }}/>
                {cloudError && <ErrorNote>{cloudError instanceof CloudImportError ? t(cloudError.key) : cloudError}</ErrorNote>}
                {cloudFile && <div className="xv-scene-actions">
                  <span>{cloudName}</span>
                  <Button size="sm" icon="trash" variant="ghost" title={t("scene3d.removeCloud")}
                    aria-label={t("scene3d.removeCloud")} onClick={() => { cloudRequest.current++; attachCloud(undefined); setCloudName(""); setCloudError(""); }}/>
                </div>}
                <div className="xv-scene-actions">
                  {(["pcd","ply"] as const).map(fmt => <Button size="sm" icon="download" key={fmt}
                    disabled={!sceneRefRaw.current?.points?.vertexCount} onClick={() => {
                      const pts = sceneRefRaw.current?.points;
                      if (pts) download("scene-" + timeNs + "." + fmt,exportCloud(rawExport.current(),fmt));
                    }}>{fmt.toUpperCase()}</Button>)}
                </div>
              </section>
            </aside>
          )}
          {!inspector && track && linkedObject && (
            <div className="xv-inspector" role="status" data-scene-waiting="">
              <div className="xv-inspector__head">
                <Button size="sm" active aria-pressed onClick={()=>trackID(false)}>{t("lab.follow")}</Button>
                <b title={linkedObject.id}><span>{linkedObject.id}</span></b>
                <Button size="sm" variant="ghost" icon="close" aria-label={t("scene3d.deselect")} onClick={()=>onLinkObject?.(null)}/>
              </div>
              <span>{t("scene.noMessage")}</span>
            </div>
          )}
          {inspector && (
            <div className="xv-inspector" role="status" data-inspector={inspector.type}>
              <div className="xv-inspector__head">
                <span className="xv-swatch" style={{ background: inspector.color }} />
                {linkedSelection.current&&linkedObject&&<Button size="sm" active={track} aria-pressed={track} data-scene-track="" onClick={()=>trackID(!track)}>{t("lab.follow")}</Button>}
                <b title={selectionLabel}><span>{selectionLabel}</span></b>
                <button
                  type="button"
                  className="xv-inspector__close"
                  onClick={() => { setSelected([]); onLinkObject?.(null); }}
                  aria-label={t("scene3d.deselect")}
                  title={t("scene3d.deselect")}
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
              <div className="xv-inspector__row">
                <span>{t("scene3d.inspectorPos")}</span>
                <code>{inspector.pos.map((v) => v.toFixed(2)).join(", ")}</code>
              </div>
              <div className="xv-inspector__row">
                <span>{t("scene3d.inspectorSize")}</span>
                <code>{inspector.size.map((v) => v.toFixed(2)).join(" × ")}</code>
              </div>
              <div className="xv-inspector__row">
                <span>{t("scene3d.inspectorColor")}</span>
                <code>{inspector.color}{inspector.alpha < 1 ? ` · ${(inspector.alpha * 100) | 0}%` : ""}</code>
              </div>
            </div>
          )}
        </div>
        {showInfo && <RenderInfoOverlay source={renderInfoRef} backend={backendLabel} software={softwareGl}
          busy={robotTools || cloudTools || !!inspector || measureMode} />}
        {!mode2D && <canvas ref={gizmoRef} className="xv-gizmo" aria-hidden="true" />}
      </div>
    </div>
  );
}
