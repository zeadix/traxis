/** One URL in one playback session. Never mix pages across object revisions. */
export interface ByteVersion {
  total?: number;
  validator?: string;
}

export const FALLBACK_LIMIT = 64 * 1024 * 1024;
export const TAIL_LIMIT = 8 * 1024 * 1024;
export class RangeIntegrityError extends Error {}

export function pinVersion(v: ByteVersion | undefined, total: number, validator?: string): void {
  if (!v) return;
  if ((v.total !== undefined && total !== v.total) ||
      (v.validator !== undefined && v.validator !== (validator ?? ""))) {
    throw new RangeIntegrityError("Recording changed during playback. Reopen the recording.");
  }
  v.total = total;
  v.validator = validator ?? "";
}

/** Require the requested interval, including suffix reads. Only an actual EOF can shorten a suffix. */
export function rangeExtent(request: string, contentRange: string) {
  const req = /^bytes=(\d*)-(\d*)$/i.exec(request);
  const res = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(contentRange.trim());
  if (!req || !res || (!req[1] && !req[2])) throw new RangeIntegrityError("Invalid or missing Content-Range");
  const [from, to, total] = res.slice(1).map(Number);
  const start = req[1] ? Number(req[1]) : Math.max(0, total - Number(req[2]));
  const end = req[1] && req[2] ? Number(req[2]) : total - 1;
  if (![from, to, total, Number(req[1]), Number(req[2])].every(Number.isSafeInteger) ||
      from > to || to >= total || from !== start || to !== end) {
    throw new RangeIntegrityError("Requested and received byte ranges differ");
  }
  return {from, to, total, bytes: to - from + 1};
}

export function checkLength(actual: number, max: number, expected?: number): void {
  if (actual > max) throw new RangeIntegrityError("Response exceeds the read budget. Enable HTTP Range or open the downloaded file.");
  if (expected !== undefined && actual !== expected) throw new RangeIntegrityError("Incomplete byte range");
}

/** Enforce limits while reading, including chunked responses without a Content-Length header. */
export async function boundedBody(body: ReadableStream<Uint8Array>, max: number, onProgress?: (bytes: number) => void, expected?: number,
  resume?: (received:number)=>Promise<ReadableStream<Uint8Array>>) {
  let reader = body.getReader();
  // Fill common validated range reads directly. Never allocate from an
  // unbounded Content-Length, and keep streamed fallback reads incremental.
  const direct = expected === max && max > 0 && max <= 8 * 1024 * 1024 ? new Uint8Array(max) : null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      let item;
      try {
        item=await reader.read();
      } catch (e) {
        if (!(e instanceof TypeError) || !resume || !total || total>=max) throw e;
        // A clean but truncated 206 is an integrity error, never a retry.
        const tail=await resume(total);
        resume=undefined;
        reader.releaseLock();
        reader=tail.getReader();
        continue;
      }
      const { done, value } = item;
      if (done) break;
      total += value.byteLength;
      onProgress?.(value.byteLength);
      checkLength(total, max);
      if (direct) direct.set(value, total - value.byteLength);
      else chunks.push(value);
    }
  } catch (error) {
    void reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (direct) {
    checkLength(total, max, expected);
    return direct.buffer;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out.buffer;
}
