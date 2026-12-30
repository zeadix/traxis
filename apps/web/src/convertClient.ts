import { mcapParts, SequenceError } from "./mcapSequence";
import { t, getLang, localWords } from "./i18n";
import words from "./timeline/sequenceWords.json";
import type { McapPosition, McapSource, McapWindow, ReadProgress, TfContext, TfSample } from "./remoteMcap";

import { buildLoadedPackage } from "./loader";
import type { XvModule } from "./wasm";

/** 内存源注册表（base → 相对路径 → 字节）；单活跃源，与桌面/本地目录 resolver 同位 */
let memFiles: Map<string, Uint8Array> | null = null;
let memBase = "";

// An event scan opens private, bounded windows without installing a resolver,
// altering the playback head or exporting a URL to the report.
const windowOrigins = new WeakMap<object, McapSource>();
export function mcapOrigin(info: object) {
  return windowOrigins.get(info);
}

/** resolver 挂钩（App 的 openPackage 在加载前调用；desktop/mem 互斥，同一位） */
export function installMemSourceResolver(
  setResolver: (
    r:
      | ((
          url: string,
          init: { method: string; range: [number, number] | null },
        ) => Promise<{
          ok: boolean;
          status: number;
          arrayBuffer(): Promise<ArrayBuffer>;
          length: number | null;
          contentRange: string;
        } | null>)
      | null,
  ) => void,
): void {
  setResolver(async (url, { method, range }) => {
    if (!memBase || !url.startsWith(`${memBase}/`)) return null;
    const rel = decodeURIComponent(url.slice(memBase.length + 1));
    const data = memFiles?.get(rel);
    if (!data)
      return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), length: 0, contentRange: "" };
    if (method === "HEAD") {
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(0),
        length: data.length,
        contentRange: "",
      };
    }
    let out = data;
    let status = 200;
    let contentRange = "";
    if (range) {
      const [from, toInf] = range;
      const to = Math.min(toInf, data.length - 1);
      out = data.slice(from, to + 1);
      status = 206;
      contentRange = `bytes ${from}-${to}/${data.length}`;
    }
    const view = out;
    return {
      ok: true,
      status,
      arrayBuffer: async () => {
        const ab = new ArrayBuffer(view.byteLength);
        new Uint8Array(ab).set(view);
        return ab;
      },
      length: view.length,
      contentRange,
    };
  });
}

// Keep layout keys stable while paging without persisting the source URL or its token.
function windowKey(source: McapSource) {
  const url = typeof source === "string" ? source.split(/[?#]/, 1)[0]
    : JSON.stringify((mcapParts(source) ?? [source]).map(f => [f.name, f.size, f.lastModified]).flat());
  let hash = 0xcbf29ce484222325n;
  for (const c of url)
    hash = BigInt.asUintN(64, (hash ^ BigInt(c.codePointAt(0)!)) * 0x100000001b3n);
  return "mem:conv/window-" + hash.toString(16) + ".mcap";
}

// Each worker handles one request at a time. Reuse only healthy, bounded
// heaps between indexed windows. Aborting an active job still stops WASM.
const idle = new Map<Worker, number>();
export function releaseMcapWorkers() {
  for (const [worker, timer] of idle) {
    clearTimeout(timer);
    worker.terminate();
  }
  idle.clear();
}

function convertWindow(bytes: Uint8Array, signal: AbortSignal, bag: boolean, indexed: boolean, context?: TfContext) {
  signal.throwIfAborted();
  const cached = indexed ? idle.keys().next().value : undefined;
  if (cached) {
    clearTimeout(idle.get(cached));
    idle.delete(cached);
  }
  const worker = cached ?? new Worker(new URL("./mcapConvert.worker.ts", import.meta.url), { type: "module" });
  return new Promise<{files: Map<string, Uint8Array>; history: TfSample[]}>((resolve, reject) => {
    const dispose = (reusable = false) => {
      signal.removeEventListener("abort", cancel);
      worker.onmessage = worker.onmessageerror = worker.onerror = null;
      if (reusable && indexed && idle.size < 2) {
        idle.set(worker, window.setTimeout(() => {
          idle.delete(worker);
          worker.terminate();
        }, 3000));
      } else worker.terminate();
    };
    const cancel = () => {
      dispose();
      reject(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
    worker.onerror = (event) => {
      dispose();
      reject(new Error(event.message));
    };
    worker.onmessage = ({ data }) => {
      const ok = !data.error && !!data.files?.length;
      dispose(ok && data.heapBytes <= 96 * 1024 * 1024);
      if (!ok) return reject(new Error(data.error || "Empty MCAP window"));
      resolve({files:new Map(data.files), history:data.history});
    };
    worker.onmessageerror = () => {
      dispose();
      reject(new Error(t("local.convertFailed")));
    };
    try {
      worker.postMessage({bytes, bag, context}, [bytes.buffer, ...(context?.chunks.map(c => c.buffer) ?? [])]);
    } catch (error) {
      dispose();
      reject(error);
    }
  });
}

// A speculative conversion must not replace files still being read by the active window.
export async function prepareMcapWindow(
  url: McapSource, position: McapPosition, signal: AbortSignal, speculative = false, progress?: ReadProgress,
  onRead?: (info: McapWindow) => void,
) {
  const { readMcapWindow, readLocalBytes, MissingIndex, OversizedChunk } = await import("./remoteMcap");
  signal.throwIfAborted();
  const bag = typeof url !== "string" && /\.bag$/i.test(url.name);
  let info: McapWindow | null = null;
  let context: TfContext | undefined;
  let bytes: Uint8Array;
  try {
    if (bag) throw new MissingIndex();
    ({bytes, info, context} = await readMcapWindow(url, position, signal, speculative, progress));
  } catch (error) {
    signal.throwIfAborted();
    if (typeof url === "string" || speculative) throw error;
    if (error instanceof SequenceError) throw new Error(localWords(words[getLang()])[error.code]);
    if (error instanceof MissingIndex && mcapParts(url)) throw new Error(localWords(words[getLang()]).index);
    if (error instanceof OversizedChunk) throw new Error(t("local.bigChunk"));
    if (!(error instanceof MissingIndex)) {
      if (error instanceof RangeError || (error instanceof Error && error.message.startsWith("Invalid MCAP")))
        throw new Error(t("local.invalid"));
      throw error;
    }
    // Unindexed recordings cannot be windowed. Never silently allocate a large
    // MCAP after a failed range read, or try to parse a damaged index as flat.
    if (!bag && url.size > 64 * 1024 * 1024) throw new Error(t("local.noIndex"));
    bytes = await readLocalBytes(url, signal, n => progress?.("read",n,url.size));
  }
  const received = info?.received ?? bytes.byteLength;
  progress?.("convert", received);
  if (info) onRead?.(info);
  const {files, history} = await convertWindow(bytes, signal, bag, !!info, context);
  signal.throwIfAborted();
  progress?.("open", received);
  const base = windowKey(url);
  const required = (path: string) => {
    const data = files.get(path);
    if (!data) throw new Error(t("local.convertFailed"));
    return data;
  };
  return {
    info,
    base,
    // Build against this window's private buffers. No resolver changes or
    // requests against the previous window while the conversion is pending.
    open(Package: XvModule["XvpPackage"], retainPacks = false) {
      signal.throwIfAborted();
      const pkg = new Package(required("index.bin"));
      pkg.load_manifest?.(required("manifest.json"));
      for (const {id, time, bytes} of history) pkg.add_tf_history?.(id, time, bytes);
      const loaded = buildLoadedPackage(pkg, base);
      if (info) windowOrigins.set(loaded.info, url);
      // Indexed windows are already bounded and resident in memory. Attach
      // their packs before publishing so panels never render an empty package.
      // Whole-file imports (including bags) retain on-demand pack loading.
      if (info || retainPacks) for (const path of loaded.packPaths) pkg.add_pack(path, required(path));
      return loaded;
    },
    activate() {
      signal.throwIfAborted();
      memFiles = files;
      memBase = base;
      signal.addEventListener(
        "abort",
        () => {
          if (memFiles === files) {
            memBase = "";
            memFiles = null;
          }
        },
        { once: true },
      );
    },
  };
}

export type PendingWindow = {
  index: number;
  controller: AbortController;
  ready: Promise<Awaited<ReturnType<typeof prepareMcapWindow>> | null>;
  info?: McapWindow;
  complete: boolean;
};

// Read consecutive segments in order (including TF history), but overlap
// conversion for sub-second local windows. HTTP keeps one speculative read.
export class McapPrefetch {
  private source?: McapSource;
  private queue: PendingWindow[] = [];
  private consuming?: PendingWindow;
  private endNs = 0;

  clear() {
    if (!this.source) return;
    for (const item of this.queue) item.controller.abort();
    this.queue = [];
    this.consuming = undefined;
    this.source = undefined;
  }

  prime(source: McapSource, index: number, endNs: number) {
    if (this.source !== source || this.queue[0]?.index !== index || this.endNs !== endNs) {
      this.clear();
      this.source = source;
      this.endNs = endNs;
      this.enqueue(source, index);
    }
    this.fill();
  }

  take(index: number) {
    if (this.queue[0]?.index !== index) {
      this.clear();
      return;
    }
    const item = this.queue.shift()!;
    // Refill as soon as a worker is free, before React commits and paints.
    // The caller now owns cancellation of the item being published.
    this.consuming = item;
    void item.ready.then(result => {
      if (this.consuming !== item) return;
      this.consuming = undefined;
      if (result) this.fill();
      else this.clear();
    });
    return item;
  }

  private fill() {
    const info = this.queue[0]?.info;
    if (!this.consuming && this.queue.length === 1 && info && this.source && typeof this.source !== "string" &&
        info.next < info.total && info.nextNs <= this.endNs && info.nextNs - info.fromNs < 1e9) {
      this.enqueue(this.source, info.next);
    }
  }

  private enqueue(source: McapSource, index: number) {
    const controller = new AbortController();
    const item: PendingWindow = {
      index, controller, complete: false,
      ready: prepareMcapWindow(source, { index }, controller.signal, true, undefined, info => {
        item.info = info;
        if (this.queue[0] === item) this.fill();
      }).then(result => {
        item.complete = true;
        return result;
      }).catch(() => null), // Misses retry with the foreground budget and error reporting.
    };
    this.queue.push(item);
  }
}
