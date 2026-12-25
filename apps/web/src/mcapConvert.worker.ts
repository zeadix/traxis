import init, { ConvertedWindow, mcap_chunk_records, normalize_bag } from "./convert-pkg/xv_convert_wasm.js";

import type { TfContext, TfSample } from "./remoteMcap";

// Keep actual MCAP log times, never retimestamp a transform to the seek
// position. The snapshot resolver filters by the playhead on every query.
function readHistory(context?: TfContext) {
  const samples: TfSample[] = [];
  if (!context?.chunks.length) return samples;
  const ids = new Set(context.ids);
  let remaining = 1024 * 1024;
  for (const chunk of context.chunks) {
    const records = mcap_chunk_records(chunk);
    const view = new DataView(records.buffer, records.byteOffset, records.byteLength);
    for (let p = 0; p < records.length;) {
      const op = records[p];
      const length = Number(view.getBigUint64(p + 1, true));
      p += 9;
      if (length > records.length - p) throw new Error("Invalid MCAP context record");
      if (op === 5 && length >= 22 && ids.has(view.getUint16(p, true))) {
        if (length > remaining || samples.length >= 4096) return samples;
        remaining -= length;
        samples.push({id:view.getUint16(p, true), time:view.getBigUint64(p+6, true),
          bytes:records.slice(p+22, p+length)});
      }
      p += length;
    }
  }
  return samples;
}

self.onmessage = async ({ data }: MessageEvent<{bytes:Uint8Array;bag:boolean;context?:TfContext}>) => {
  try {
    const wasm = await init();
    const history = readHistory(data.context);
    const windowFiles = new ConvertedWindow(data.bag ? normalize_bag(data.bytes) : data.bytes);
    const buffers = history.map(sample => sample.bytes.buffer);
    const files: [string, Uint8Array][] = [];
    try {
      for (let name = windowFiles.next_name(); name !== undefined; name = windowFiles.next_name()) {
        const bytes = windowFiles.take_file()!;
        buffers.push(bytes.buffer as ArrayBuffer);
        files.push([name, bytes]);
      }
    } finally {
      windowFiles.free();
    }
    self.postMessage({ files, history, heapBytes: wasm.memory.buffer.byteLength }, { transfer: buffers });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
