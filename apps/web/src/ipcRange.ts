/**
 * 桌面取数层的区间算术（R5）。原生一次最多带回一段（64MB），前端要的区间可能更大；
 * 这里把「一个请求落在多长的文件上」和「分几次读」算清楚。纯函数，tauri-bridge.ts 用。
 */

export const IPC_CHUNK = 32 * 1024 * 1024;

/** 一个请求最终读哪一段（闭区间）。状态码照 HTTP：带 Range 且落得上是 206，越界是 416，不带是 200。 */
export interface ResolvedRange {
  status: 200 | 206 | 416;
  from: number;
  to: number;
}

export function resolveRange(range: [number, number] | null, size: number): ResolvedRange {
  if (!range) return { status: 200, from: 0, to: size - 1 };
  const from = range[0];
  const to = Math.min(range[1], size - 1);
  if (from < 0 || from > to) return { status: 416, from, to };
  return { status: 206, from, to };
}

/** Range 头 → 闭区间；不认识的头（没写、写坏了、空区间）返回 null。
 *  xFetch 的解析只认 `bytes=a-b`（后缀区间 `bytes=-N` 走不进去），需要后缀区间的取数层自己解析一遍。 */
export function parseRangeHeader(header: string | null | undefined, size: number): [number, number] | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) {
    // 后缀区间：最后 N 个字节
    const n = Number(m[2]);
    return n === 0 ? null : [Math.max(0, size - n), size - 1];
  }
  const from = Number(m[1]);
  const to = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return from <= to ? [from, to] : null;
}

/** [from, to] 切成每段不超过 chunk 的闭区间。 */
export function splitRange(from: number, to: number, chunk = IPC_CHUNK): [number, number][] {
  const out: [number, number][] = [];
  for (let a = from; a <= to; a += chunk) out.push([a, Math.min(a + chunk - 1, to)]);
  return out;
}

/** 分段读出 [from, to]；底层读到文件尾（短读）就停，返回实际读到的字节。 */
export async function readRangeBy(
  read: (offset: number, len: number) => Promise<ArrayBuffer>,
  from: number,
  to: number,
  chunk = IPC_CHUNK,
): Promise<ArrayBuffer> {
  const out = new Uint8Array(Math.max(0, to - from + 1));
  let pos = 0;
  for (const [a, b] of splitRange(from, to, chunk)) {
    const want = b - a + 1;
    const got = new Uint8Array(await read(a, want));
    if (got.byteLength > want) throw new Error(`底层多读了：要 ${want} 字节，回来 ${got.byteLength}`);
    out.set(got, pos);
    pos += got.byteLength;
    if (got.byteLength < want) break;
  }
  return pos === out.length ? out.buffer : out.slice(0, pos).buffer;
}
