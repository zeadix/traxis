/**
 * 极简 zip 读取（给扩展包 `.xvext` 用）：只认中央目录 + store / deflate 两种压缩，不碰 zip64。
 *
 * 扩展包是几百 KB 的小文件，`xvdata ext pack` 写的是不压缩的 store；这里把解压也认上，
 * 是为了让别人用系统自带的 zip 工具打的包一样能装。CRC 逐条核对，坏了就抛。
 */
import { t } from "../i18n.ts";

// Limit transport as well as unpacked data. A forged zip directory or Content-Length
// must not cause the UI to buffer an unbounded payload before it can reject it.
export const MAX_EXTENSION_BYTES = 64 * 1024 * 1024;
const MAX_FILES = 512;
export async function readBounded(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        throw Error("Extension size limit exceeded");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export interface ZipEntry {
  name: string;
  /** 解压后的字节数 */
  size: number;
  /** 0 = store，8 = deflate */
  method: 0 | 8;
}

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const MAX_COMMENT = 0xffff;

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number) => (u16(b, at) | (u16(b, at + 2) << 16)) >>> 0;
const decoder = new TextDecoder();

interface Scanned extends ZipEntry {
  crc: number;
  compSize: number;
  /** 本地文件头的偏移 */
  offset: number;
}

function scan(bytes: Uint8Array): Scanned[] {
  if (bytes.length > MAX_EXTENSION_BYTES) throw Error("Extension size limit exceeded");
  // EOCD 在最后，后面最多跟 64KB 注释；从后往前找签名
  const min = Math.max(0, bytes.length - 22 - MAX_COMMENT);
  let eocd = -1;
  for (let at = bytes.length - 22; at >= min; at--) {
    if (u32(bytes, at) === SIG_EOCD && at + 22 + u16(bytes, at + 20) === bytes.length) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是 zip：尾部没有中央目录结束记录");
  const count = u16(bytes, eocd + 10);
  const size = u32(bytes, eocd + 12);
  const offset = u32(bytes, eocd + 16);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw new Error("暂不支持 zip64");
  const end = offset + size;
  if (end > eocd || end > bytes.length) throw new Error("zip 的中央目录越界");
  const out: Scanned[] = [];
  const names = new Set<string>();
  if (count > MAX_FILES) throw Error("Too many extension files");
  let total = 0;
  let at = offset;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || u32(bytes, at) !== SIG_CENTRAL) throw new Error(`zip 的中央目录第 ${i + 1} 条读不出来`);
    const method = u16(bytes, at + 10);
    const nameLen = u16(bytes, at + 28);
    const extraLen = u16(bytes, at + 30);
    const commentLen = u16(bytes, at + 32);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    total += u32(bytes, at + 24);
    if (total > MAX_EXTENSION_BYTES) throw Error("Extension size limit exceeded");
    if (at + 46 + nameLen + extraLen + commentLen > end || !isSafeEntryName(name) || names.has(name))
      throw Error("Invalid extension file name");
    names.add(name);
    if (method !== 0 && method !== 8) throw new Error(`zip 里用了不支持的压缩方式（${method}）：${name}`);
    out.push({
      name,
      method: method as 0 | 8,
      crc: u32(bytes, at + 16),
      compSize: u32(bytes, at + 20),
      size: u32(bytes, at + 24),
      offset: u32(bytes, at + 42),
    });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function inflateRaw(bytes: Uint8Array, limit:number): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return readBounded(stream, limit);
}

function readOne(bytes: Uint8Array, e: Scanned): Promise<Uint8Array> | Uint8Array {
  if (u32(bytes, e.offset) !== SIG_LOCAL) throw new Error(`zip 条目的本地文件头不对：${e.name}`);
  const dataAt = e.offset + 30 + u16(bytes, e.offset + 26) + u16(bytes, e.offset + 28);
  if (dataAt + e.compSize > bytes.length) throw new Error(`zip 条目越界：${e.name}`);
  const stored = bytes.subarray(dataAt, dataAt + e.compSize);
  const check = (data: Uint8Array) => {
    if (data.length !== e.size) throw new Error(`zip 条目长度不对：${e.name}（${data.length} ≠ ${e.size}）`);
    if (crc32(data) !== e.crc) throw new Error(`zip 条目的 CRC 不对：${e.name}`);
    return data;
  };
  return e.method === 0 ? check(stored.slice()) : inflateRaw(stored,e.size).then(check);
}

/** 从 zip 字节里读出条目表；尾部没有 EOCD 就不是 zip。 */
export function readZipDirectory(bytes: Uint8Array): ZipEntry[] {
  return scan(bytes).map(({ name, size, method }) => ({ name, size, method }));
}

/** 取一个条目的内容（核对长度与 CRC）。 */
export function readZipEntry(bytes: Uint8Array, name: string): Promise<Uint8Array> {
  const e = scan(bytes).find((x) => x.name === name);
  if (!e) return Promise.reject(new Error(t("ext.zipNoEntry", { name })));
  return Promise.resolve(readOne(bytes, e));
}

/** 整包解开成一个表（条目名 → 内容）。目录条目（以 / 结尾的）跳过。 */
export async function unzipAll(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  for (const e of scan(bytes)) {
    if (e.name.endsWith("/")) continue;
    out.set(e.name, await readOne(bytes, e));
  }
  return out;
}

/** 条目名是否安全：不以 `/` 开头、没有 `..` 段、没有反斜杠与空字节 */
export function isSafeEntryName(name: string): boolean {
  return name.length > 0 && !name.startsWith("/") && !name.includes("\\") && !name.includes("\0") && !name.split("/").includes("..");
}
