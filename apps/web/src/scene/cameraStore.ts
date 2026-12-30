/**
 * 3D 面板相机状态持久化（按 包 + 面板实例 隔离）。
 *
 * 为什么需要：`MosaicWindow` 用 `${win.id}-${packEpoch}` 作 key，pack 按需加载
 * 完成后包序号变化会 **重挂载** 面板——相机是组件内 ref，一重挂载就回到默认值，
 * 随后又触发一次自动取景。表现为"勾选一个场景通道，镜头就跳走"。
 *
 * 把相机与"是否已取景"存到模块级，重挂载后原样恢复，镜头不动。
 * 顺带让关闭再打开面板也能保持视角（与 Foxglove 一致）。
 */

export interface StoredCamera {
  yaw: number;
  pitch: number;
  dist: number;
  mode2D: boolean;
  target?: [number, number, number];
}

interface Entry {
  camera: StoredCamera;
  /** 已取景的键（`channelId:fixedFrame`）；空串表示还没取过景 */
  fittedKey: string;
  /** 用户/自动选定的固定坐标系（重挂载后沿用，避免又触发一次取景） */
  fixedFrame?: string;
  /** 用户是否手动调整过视角（调整过就永不再自动取景） */
  moved?: boolean;
}

const STORAGE_KEY = "xv-cameras";
const store = new Map<string, Entry>();
/** 只保留最近若干面板，避免长时间会话无限增长 */
const MAX_ENTRIES = 32;

// B3：启动时从 localStorage 恢复（刷新后相机视角保持）；写入失败（隐私模式等）退回内存
try {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, Entry>)) store.set(k, v);
} catch {
  /* 损坏的存档当作没有 */
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

function persist(): void {
  if (saveTimer !== null) return; // 拖动中连续调用：合并成一次写
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(store)));
    } catch {
      /* 写不进就算了（内存里仍在） */
    }
  }, 400);
}

export function loadCameraState(key: string): Entry | undefined {
  return store.get(key);
}

export function saveCameraState(key: string, camera: StoredCamera, fittedKey: string, fixedFrame?: string, moved?: boolean): void {
  store.set(key, {
    camera: { ...camera, target: camera.target ? ([...camera.target] as [number, number, number]) : undefined },
    fittedKey,
    fixedFrame,
    moved,
  });
  if (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
  persist();
}

// ---- U6 相机同步：多个 3D 面板共享视角（模块级事件，同页即时生效） ----
const syncListeners = new Set<(cam: StoredCamera, fromKey: string, group?: object) => void>();
let syncOn = false;

/** 开/关相机同步。开启后每个面板 persistCam 都会广播，其他面板即时套用（最后写入者胜）。 */
export function setCameraSync(on: boolean): void {
  syncOn = on;
}
export function isCameraSync(): boolean {
  return syncOn;
}
/** 面板 persistCam 时调用；未开启同步是空操作。 */
export function publishCamera(fromKey: string, cam: StoredCamera, group?: object): void {
  if (!group && !syncOn) return;
  for (const fn of syncListeners) fn(cam, fromKey, group);
}
export function subscribeSyncCameras(fn: (cam: StoredCamera, fromKey: string, group?: object) => void): () => void {
  syncListeners.add(fn);
  return () => {
    syncListeners.delete(fn);
  };
}
