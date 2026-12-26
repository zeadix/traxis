/**
 * F2：本地目录包直开（File System Access）。不起服务器也能打开本地 XVP 目录包。
 * 目录递归走一遍，登记相对路径 → 文件句柄；读取用 file.slice（Range 天然支持）。
 * 不支持的浏览器（Firefox/Safari）没有 showDirectoryPicker——启动页和打开菜单隐藏目录入口。
 */
import { setResolver } from "./xfetch";

export function supportsLocalDir(): boolean {
  return typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function";
}

type DirHandleLike = {
  values: () => AsyncIterableIterator<DirHandleLike | FileHandleLike>;
  kind: string;
  name: string;
};

type FileHandleLike = {
  kind: "file";
  name: string;
  getFile: () => Promise<File>;
};

export interface LocalDirSource {
  baseUrl: string;
  /** Install only once the user has chosen a directory and the request is still current. */
  activate: () => void;
}

/** 递归登记目录里全部文件（相对路径）。 */
async function walk(handle: DirHandleLike, prefix: string, map: Map<string, FileHandleLike>): Promise<void> {
  for await (const entry of handle.values()) {
    if (entry.kind === "directory") {
      await walk(entry as DirHandleLike, `${prefix}${entry.name}/`, map);
    } else {
      map.set(`${prefix}${entry.name}`, entry as FileHandleLike);
    }
  }
}

/** 让用户选目录，登记好后把 resolver 接到 xFetch 上，返回可直接 open 的包源。 */
export async function pickLocalDir(): Promise<LocalDirSource | null> {
  const picker = (window as unknown as { showDirectoryPicker?: (o?: unknown) => Promise<DirHandleLike> }).showDirectoryPicker;
  if (!picker) return null;
  let root: DirHandleLike;
  try {
    root = await picker({ mode: "read" });
  } catch {
    return null; // 用户取消
  }
  return dirSourceFromEntry(root);
}

/** Both the picker and DataTransferItem.getAsFileSystemHandle return directory handles. */
export async function dirSourceFromEntry(entry: unknown): Promise<LocalDirSource | null> {
  const root = entry as DirHandleLike | null;
  if (root?.kind !== "directory" || typeof root.values !== "function") return null;
  const map = new Map<string, FileHandleLike>();
  await walk(root, "", map);
  const base = `local:${root.name}`;
  const resolve: NonNullable<Parameters<typeof setResolver>[0]> = async (url, { method, range }) => {
    if (!url.startsWith(`${base}/`)) return null;
    const rel = url.slice(base.length + 1);
    const file = map.get(rel);
    if (!file) return null;
    const f = await file.getFile();
    if (method === "HEAD") {
      return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0), length: f.size, contentRange: "" };
    }
    if (range) {
      const [from, toInf] = range;
      const to = Math.min(Number.isFinite(toInf) ? toInf + 1 : f.size, f.size);
      const buf = await f.slice(from, to).arrayBuffer();
      return { ok: true, status: 206, arrayBuffer: async () => buf, length: to - from, contentRange: `bytes ${from}-${to - 1}/${f.size}` };
    }
    return { ok: true, status: 200, arrayBuffer: async () => f.arrayBuffer(), length: f.size, contentRange: "" };
  };
  return {
    baseUrl: base,
    activate() {
      (window as unknown as { __xvDirHandle?: DirHandleLike }).__xvDirHandle = root;
      setResolver(resolve);
    },
  };
}
