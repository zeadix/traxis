/**
 * Tauri 桌面桥：探测桌面环境并用原生命令替代 HTTP fetch。
 * 接口形状与 loader.ts 的 LoadedPackage 对齐（同一 UI 双端复用）。
 *
 * R5 起桌面能打开三种东西，先问一句 `desktopProbePath` 再分流：
 *   目录包    按文件读（installDesktopResolver）
 *   单文件包  按字节区间读（installDesktopBundleResolver）
 *   录制      原生抽成目录包，再按目录包开（desktopConvertRecording）
 * 取数走二进制 IPC、一次一段（ipcRange.ts），Web 的整条加载管线（索引 / 懒加载 pack / sidecar /
 * 单文件包条目）零改动复用。壳那一侧只认「打开过的」包（见 apps/desktop/src-tauri/src/main.rs）。
 */

import { setResolver, type XResponse } from "./xfetch";
import { IPC_CHUNK, parseRangeHeader, readRangeBy, resolveRange } from "./ipcRange";

interface TauriInvoke {
  (cmd: string, args?: Record<string, unknown> | Uint8Array): Promise<unknown>;
}

interface TauriInternals {
  invoke: TauriInvoke;
  transformCallback: (cb: (m: unknown) => void) => number;
  unregisterCallback: (id: number) => void;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    __TAURI__?: { invoke: TauriInvoke };
  }
}

export function isDesktop(): boolean {
  return typeof window !== "undefined" && !!window.__TAURI_INTERNALS__;
}

export async function saveRecording(name:string,size:number) {
  if(!await invoke()("recording_save_begin",{name,size}))throw new DOMException("Cancelled","AbortError");
  return {
    async write(data:Uint8Array){await invoke()("recording_save_chunk",data);},
    async finish(commit:boolean){await invoke()("recording_save_finish",{commit});},
  };
}

function internals(): TauriInternals {
  // Tauri 2 注入 __TAURI_INTERNALS__；直接用它，不给 web 应用加 @tauri-apps/api 依赖
  const w = window.__TAURI_INTERNALS__ as TauriInternals | undefined;
  if (!w) throw new Error("不在 Tauri 桌面环境");
  return w;
}

function invoke(): TauriInvoke {
  return internals().invoke;
}

export function openReviewWindow(query: string, localPath?: string) {
  return invoke()("open_review_window", { query, localPath });
}

export function openPanelGuide(panel: string, locale: string) {
  return invoke()("open_panel_guide", { panel, locale });
}

export async function openAboutLink(key: "website" | "source" | "issues" | "email"): Promise<void> {
  await invoke()("open_about_link", { key });
}

/** 壳回二进制的命令（Rust 那头返回 tauri::ipc::Response）。 */
async function invokeBinary(cmd: string, args: Record<string, unknown>): Promise<ArrayBuffer> {
  const r = await invoke()(cmd, args);
  if (r instanceof ArrayBuffer) return r;
  // 兜底：万一拿到的是字节数组 / 视图，也别直接崩
  if (Array.isArray(r)) return new Uint8Array(r).buffer;
  if (ArrayBuffer.isView(r)) return (r as Uint8Array).slice().buffer as ArrayBuffer;
  throw new Error(`${cmd} 没有回二进制`);
}

export type DesktopPathKind = "dir-package" | "bundle" | "recording" | "dir" | "unknown";

export interface DesktopPathInfo {
  kind: DesktopPathKind;
  /** 文件字节数；目录是 null */
  size: number | null;
}

/** 一个本地路径是什么：目录包 / 单文件包 / 能转的录制 / 别的目录 / 不认识。 */
export async function desktopProbePath(path: string): Promise<DesktopPathInfo> {
  return (await invoke()("probe_path", { path })) as DesktopPathInfo;
}

export interface DesktopPackage {
  path: string;
  trackCount: number;
  channelCount: number;
  messageCount: number;
  startNs: number;
  endNs: number;
  videoTracks: { id: number; frames: number; bitrate: number }[];
}

export async function desktopOpenPackage(path: string): Promise<DesktopPackage> {
  return (await invoke()("open_package_dir", { path })) as DesktopPackage;
}

/** 打开单文件包（.xvp）：登记到壳里，返回文件大小；之后的读走 installDesktopBundleResolver。 */
export async function desktopOpenBundle(path: string): Promise<number> {
  const r = (await invoke()("open_bundle_file", { path })) as { size: number | null };
  return r.size ?? 0;
}

const NOT_FOUND: XResponse = {
  ok: false,
  status: 404,
  arrayBuffer: async () => new ArrayBuffer(0),
  length: null,
  contentRange: "",
};

/**
 * 把一次取数落成区间读：HEAD 报长度；带 Range 的回 206（越界 416）；不带 Range 整份读。
 * 后缀区间（单文件包找中央目录用 `bytes=-N`）xFetch 的解析不认，这里按 Range 头自己来。
 */
async function serveRange(
  method: string,
  range: [number, number] | null,
  rangeHeader: string | undefined,
  size: number,
  read: (offset: number, len: number) => Promise<ArrayBuffer>,
): Promise<XResponse> {
  if (method === "HEAD") {
    return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0), length: size, contentRange: "" };
  }
  const effective = rangeHeader?.startsWith("bytes=-") ? parseRangeHeader(rangeHeader, size) : range;
  const { status, from, to } = resolveRange(effective, size);
  if (status === 416) {
    return { ok: false, status, arrayBuffer: async () => new ArrayBuffer(0), length: 0, contentRange: `bytes */${size}` };
  }
  const body = await readRangeBy(read, from, to, IPC_CHUNK);
  return {
    ok: true,
    status,
    arrayBuffer: async () => body,
    length: body.byteLength,
    contentRange: status === 206 ? `bytes ${from}-${from + body.byteLength - 1}/${size}` : "",
  };
}

/**
 * G1：桌面目录包的取数层——`local:desktop/<rel>` 路由到原生区间读，
 * 让 Web 的整条加载管线（openXvpDirPackage / lazy-packs / 稀疏 pack / sidecar）在桌面端零改动复用。
 * 一个包可能有几个 GB：不整文件读，按请求的区间取（长度问一次记住）。
 */
export function installDesktopResolver(pkgPath: string): void {
  const prefix = "local:desktop/";
  const lens = new Map<string, number>();
  const lenOf = async (rel: string): Promise<number> => {
    let n = lens.get(rel);
    if (n === undefined) {
      n = Number(await invoke()("file_len", { path: pkgPath, rel }));
      lens.set(rel, n);
    }
    return n;
  };
  setResolver(async (url, { method, range, rangeHeader }) => {
    if (!url.startsWith(prefix)) return null;
    const rel = decodeURIComponent(url.slice(prefix.length));
    try {
      return await serveRange(method, range, rangeHeader, await lenOf(rel), (offset, len) =>
        invokeBinary("read_package_file", { path: pkgPath, rel, offset, len }),
      );
    } catch {
      return NOT_FOUND;
    }
  });
}

/** 单文件包在取数层里的地址前缀（所有读都落到那一个文件上）。 */
export const DESKTOP_BUNDLE_BASE = "local:desktop-bundle";

/** 单文件包的取数层：整份文件就是包，按字节区间读（zip 的中央目录在文件尾，条目在中间）。 */
export function installDesktopBundleResolver(bundlePath: string, size: number): void {
  setResolver(async (url, { method, range, rangeHeader }) => {
    if (!url.startsWith(DESKTOP_BUNDLE_BASE)) return null;
    try {
      return await serveRange(method, range, rangeHeader, size, (offset, len) =>
        invokeBinary("read_package_file", { path: bundlePath, rel: null, offset, len }),
      );
    } catch {
      return NOT_FOUND;
    }
  });
}

/** G2：原生对话框选文件（.xvp / .mcap / .bag / .db3）或目录；用户取消返回 null */
export async function desktopPickPath(kind: "file" | "dir"): Promise<string | null> {
  return (await invoke()("pick_open_path", { kind })) as string | null;
}

/** 冒烟验收的观测点：壳那边设了 XV_SMOKE_RESULT 才真的写一行，否则什么都不做（失败也吞掉）。 */
export async function desktopSmokeMark(line: string): Promise<void> {
  try {
    await invoke()("smoke_mark", { line });
  } catch {
    /* 观测点写不进去不影响应用 */
  }
}

/** G2：文件关联的待打开路径（双击启动，或应用开着时又双击）——取走即清；没有返回 null。 */
export async function desktopTakeOpenPath(): Promise<string | null> {
  return ((await invoke()("take_open_path")) as string | null) ?? null;
}

/** 壳发来事件时调 handler（载荷取 payload）。返回取消监听的函数。 */
async function listenDesktopEvent<T>(event: string, handler: (payload: T) => void): Promise<() => void> {
  const t = internals();
  const id = t.transformCallback((m) => handler((m as { payload?: T }).payload as T));
  const eventId = (await t.invoke("plugin:event|listen", { event, target: { kind: "Any" }, handler: id })) as number;
  return () => {
    t.unregisterCallback(id);
    void t.invoke("plugin:event|unlisten", { event, eventId });
  };
}

/**
 * 拖入窗口的文件（Tauri 接管了文件拖放，网页的 drop 事件里拿不到路径，要从这个事件来）。
 * 返回取消监听的函数。
 */
export function onDesktopDrop(handler: (paths: string[]) => void): Promise<() => void> {
  return listenDesktopEvent<{ paths: string[] }>("tauri://drag-drop", (p) => handler(p?.paths ?? []));
}

/** 又一个文件要打开（macOS 上应用已经开着时再双击）：收到后去取待打开的路径。 */
export function onDesktopOpenPath(handler: () => void): Promise<() => void> {
  return listenDesktopEvent<unknown>("xv-open-path", () => handler());
}

export interface RecordingFileInfo {
  path: string;
  name: string;
  size: number;
}

/** 桌面端：扫描目录下的录制（.mcap / .bag / .db3，批量转换 GUI 的输入列表）。 */
export async function scanRecordings(dir: string): Promise<RecordingFileInfo[]> {
  const r = (await invoke()("scan_recordings", { dir })) as { files: RecordingFileInfo[] };
  return r.files;
}

export interface BatchConvertOptions {
  video: boolean;
  crf: number;
  preset: string;
  gop: number;
  codec: string;
  /** 输出最大宽度（像素）；null = 不缩放 */
  maxWidth: number | null;
  /** sensor_msgs/CompressedImage：原样保留，还是解码后重新编码进视频轨 */
  jpegPolicy: "keep" | "transcode";
  force: boolean;
  jobs: number;
  /** ffmpeg 可执行文件（视频转码用；安装包不带 ffmpeg）；空 / 不给 = PATH 上的 */
  ffmpeg?: string;
}

export interface ConvertProgress {
  phase: "start" | "file-done" | "done" | "cancelled";
  done?: number;
  total?: number;
  ok?: boolean;
}

/** G3：进度通道（Tauri 2 IPC Channel 协议：__CHANNEL__:<transformCallback id>） */
function makeProgressChannel(onProgress: (p: ConvertProgress) => void): string {
  const id = internals().transformCallback((msg) => onProgress(msg as ConvertProgress));
  return `__CHANNEL__:${id}`;
}

/** 桌面端：批量转换（原生 xv-convert 核心，非 wasm）。onProgress 仅桌面有效。 */
export async function convertBatch(
  inputDir: string,
  outputDir: string,
  opts: BatchConvertOptions,
  onProgress?: (p: ConvertProgress) => void,
): Promise<{
  results: { input: string; output: string; ok: boolean; skipped?: boolean; messages?: number; error?: string }[];
  okCount: number;
  total: number;
  cancelled?: boolean;
}> {
  const args: Record<string, unknown> = { inputDir, outputDir, opts };
  if (onProgress) args.onProgress = makeProgressChannel(onProgress);
  return (await invoke()("convert_batch", args)) as {
    results: { input: string; output: string; ok: boolean; skipped?: boolean; messages?: number; error?: string }[];
    okCount: number;
    total: number;
    cancelled?: boolean;
  };
}

/** G3：请求中断批量转换（取消后不再开新文件；在途的跑完） */
export async function convertCancel(): Promise<void> {
  await invoke()("convert_cancel");
}

/**
 * 首次打开录制会写入应用缓存。源内容、格式、应用版本与转换选项匹配时复用已完成的目录包。
 * 参数与 `xvdata convert` 的默认一致——不转视频；要视频轨走批量转换或命令行加 --video。
 */
export async function desktopConvertRecording(path: string): Promise<{ output: string; reused: boolean }> {
  return (await invoke()("convert_recording", { path, opts: {} })) as { output: string; reused: boolean };
}

export async function updateCommand<T>(cmd: "update_info"|"check_update"|"download_update"|"install_update",args?: Record<string, unknown>) {
  return await invoke()(cmd,args) as T;
}
