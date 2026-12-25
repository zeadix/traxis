/**
 * 审查点标注（B10 + J3）：时间点 + 区间事件 + 备注 + 可选 3D 位置。
 * J3 随包走（sidecar）：优先读包里的 annotations.json（目录包在包目录下，单文件包是 bundle 的条目），
 * 有 File System Access 句柄时自动写回；否则导出/导入手动搬运。
 * localStorage 仍是缓存兜底（sidecar 缺失时用它）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {shareable} from "./catalog";
import { readSidecar } from "./sparsePack";
import { demoId } from "./telemetry/projects";

export interface Annotation {
  id: string;
  timeNs: number;
  /** 区间事件结束时间（缺省 = 时间点标注） */
  t1Ns?: number;
  note: string;
  /** 可选 3D 位置（世界系，来自 3D 面板选中/相机目标） */
  position?: [number, number, number];
  createdAt: number;
}

const key = (pkgUrl: string) => `xv-annots:${pkgUrl}`;
const SIDECAR = "annotations.json";

/** local: 目录源打开时登记的句柄（localDir.ts 写入），有它才能自动写回 sidecar */
function dirHandle(): FileSystemDirectoryHandle | null {
  return (window as Window & { __xvDirHandle?: FileSystemDirectoryHandle }).__xvDirHandle ?? null;
}

export function loadAnnotations(pkgUrl: string): Annotation[] {
  try {
    const raw = localStorage.getItem(key(pkgUrl));
    return raw ? (JSON.parse(raw) as Annotation[]) : [];
  } catch {
    return [];
  }
}

/**
 * 包地址是不是能试探 sidecar 的：没有自定义 scheme 的都算（根相对路径、http(s)、local:、mem: 这些）；
 * 扩展数据源的地址带 `<id>:` 形式的 scheme（`csv:…`），那不是包，别去 fetch。
 */
const probeable = (pkgUrl: string) => pkgUrl === "" || !/^[a-z][a-z0-9+.-]*:/i.test(pkgUrl) || /^(https?|local|mem|blob):/i.test(pkgUrl);

/** 自动写回 sidecar（仅 local: 目录源有句柄时；HTTP 包写不了，靠导出/导入） */
type SaveState = "local" | "saved" | "pending" | "failed" | "memory";
const draftKey = (url: string) => key(url) + ":pending";
let writes = Promise.resolve();
export function persistAnnotations(url: string, list: Annotation[]): Promise<SaveState> {
  const handle = dirHandle();
  const writable = handle && url === "local:" + handle.name;
  let cached = false;
  const value = JSON.stringify(list);
  try {
    localStorage.setItem(key(url), value);
    localStorage.setItem(draftKey(url), writable ? "pending" : "local");
    cached = true;
  } catch { /* report below */ }
  if (!handle || !writable) return Promise.resolve(cached ? "local" : "memory");
  // Capture the current directory before queuing. Never write through a later source.
  const task = writes.then(async () => {
    const file = await handle.getFileHandle(SIDECAR, { create: true });
    const stream = await file.createWritable();
    try {
      await stream.write(JSON.stringify(list, null, 2));
      await stream.close();
    } catch (err) {
      await stream.abort().catch(() => {});
      throw err;
    }
    try {
      if (localStorage.getItem(key(url)) === value) localStorage.removeItem(draftKey(url));
    } catch { /* file saved */ }
  });
  writes = task.catch(() => {});
  return task.then(() => "saved" as const, () => cached ? "failed" as const : "memory" as const);
}

/**
 * 读包里的 sidecar（目录包在包目录下，单文件包是 bundle 的条目；HTTP 与 local: 都走 xFetch 解析层）；
 * 404/缺失返回 null。非 JSON（404 文本 / SPA 回退 HTML）同样视为无 sidecar——数组与对象都是合法 sidecar。
 */
async function fetchSidecar(pkgUrl: string): Promise<Annotation[] | null> {
  if (!pkgUrl || pkgUrl.includes("?")) return null;
  try {
    const bytes = await readSidecar(pkgUrl, SIDECAR);
    if (!bytes) return null;
    const text = new TextDecoder().decode(bytes).trimStart();
    if (!(text.startsWith("{") || text.startsWith("["))) return null;
    const list = JSON.parse(text) as Annotation[];
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

export function useAnnotations(pkgUrl: string) {
  const [items, setItems] = useState<Annotation[]>(() => loadAnnotations(pkgUrl));
  const [status, setStatus] = useState<SaveState>();
  const seq = useRef(0);
  const current = useRef(items);
  useEffect(() => {
    const request = ++seq.current;
    current.current = loadAnnotations(pkgUrl);
    setItems(current.current);
    setStatus(undefined);
    let draft = null;
    try { draft = localStorage.getItem(draftKey(pkgUrl)); } catch { /* storage unavailable */ }
    if (draft) {
      setStatus(draft === "local" ? "local" : "failed");
    } else if (!demoId(pkgUrl) && probeable(pkgUrl)) {
      void fetchSidecar(pkgUrl).then((sidecar) => {
        if (seq.current !== request || !sidecar) return;
        current.current = sidecar;
        setItems(sidecar);
        try { localStorage.setItem(key(pkgUrl), JSON.stringify(sidecar)); } catch { /* optional cache */ }
      });
    }
    return () => { seq.current++; };
  }, [pkgUrl]);
  const update = useCallback((next: Annotation[]) => {
    const request = ++seq.current;
    current.current = next;
    setItems(next);
    setStatus("pending");
    void persistAnnotations(pkgUrl, next).then(result => {
      if (seq.current === request) setStatus(result);
    });
  }, [pkgUrl]);
  const add = useCallback(
    (timeNs: number, note: string, position?: [number, number, number], t1Ns?: number) => {
      const a: Annotation = {
        id: `a-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        timeNs,
        t1Ns,
        note,
        position,
        createdAt: Date.now(),
      };
      update([...current.current, a]);
      return a;
    },
    [pkgUrl, update],
  );
  return { annotations: items, update, add, status };
}

/** 标注深链：打开即定位到该标注（相对包起点的秒） */
export function annotationDeepLink(pkgUrl: string, startNs: number, a: Annotation): string {
  const rel = Math.max(0, (a.timeNs - startNs) / 1e9).toFixed(3);
  if (!shareable(pkgUrl)) return "";
  const u = new URL(location.pathname,location.origin);
  u.searchParams.set("pkg", pkgUrl);
  u.searchParams.set("t", rel);
  u.hash = "";
  return u.toString();
}
