/**
 * 取一帧图像（图像面板、对比面板共用）。
 *
 * 优先走字节直通：wasm 把 `[u32 头长度][JSON 头][图像字节]` 一次拷贝交出来，图像那一段直接做 Blob。
 * 原先只有 base64 的 JSON：一帧原始图像要先膨胀三分之一、再被 JSON 解析器扫一遍——
 * 1080p 的 rgb8 一帧 6 MB，字符串 8 MB，高帧率相机播放时主线程吃紧。
 * 实时数据源没有字节直通的入口，退回 base64。
 */
import type { XvpPackage } from "./wasm";

export interface ImageInfo {
  channel: number;
  topic: string;
  t: number;
  frameId: string;
  format: string;
  size: number;
  width: number | null;
  height: number | null;
  pixelEncoding: string | null;
}

type ImageSource = Pick<XvpPackage, "image_message" | "image_message_bytes">;

export function readImage(ds: ImageSource, channelId: number, timeNs: number): { info: ImageInfo; bytes: Uint8Array<ArrayBuffer> } {
  if (ds.image_message_bytes) {
    const packed = ds.image_message_bytes(channelId, timeNs);
    const headerLen = new DataView(packed.buffer, packed.byteOffset, 4).getUint32(0, true);
    const info = JSON.parse(new TextDecoder().decode(packed.subarray(4, 4 + headerLen))) as ImageInfo;
    // wasm 与实时源交出来的都是 ArrayBuffer 上的视图（不是 SharedArrayBuffer），Blob 要这个保证
    return { info, bytes: packed.subarray(4 + headerLen) as Uint8Array<ArrayBuffer> };
  }
  const m = JSON.parse(ds.image_message!(channelId, timeNs)) as ImageInfo & { base64?: string };
  return { info: m, bytes: Uint8Array.from(atob(m.base64 ?? ""), (c) => c.charCodeAt(0)) };
}

/** wasm 给的格式标识 → 浏览器的 MIME */
export function imageMime(format: string): string {
  return `image/${format === "jpg" ? "jpeg" : format}`;
}

/** Decode off-screen. Do not change the visible src or frame timestamp
 * while a new Blob is loading. Only the latest request can publish. */
export class ImageSwap {
  private visible?: HTMLImageElement;
  private loading?: HTMLImageElement;

  show(frame: ReturnType<typeof readImage>, ready: (url: string, info: ImageInfo, decoded: HTMLImageElement) => void,
       failed: (error: unknown) => void) {
    const { info, bytes } = frame;
    this.cancelPending();
    const next = new Image();
    this.loading = next;
    next.src = URL.createObjectURL(new Blob([bytes], { type: imageMime(info.format) }));
    void next.decode().then(() => {
      if (this.loading !== next) return;
      this.loading = undefined;
      const previous = this.visible;
      this.visible = next;
      ready(next.src, info, next);
      if (previous) URL.revokeObjectURL(previous.src);
    }, (error) => {
      if (this.loading !== next) return;
      this.loading = undefined;
      URL.revokeObjectURL(next.src);
      failed(error);
    });
  }

  private cancelPending() {
    const pending = this.loading;
    if (!pending) return;
    this.loading = undefined;
    // A src assignment can enqueue a fetch for the next microtask. Cancel the
    // element first so it cannot start reading an already revoked Blob.
    const url = pending.src;
    pending.removeAttribute("src");
    URL.revokeObjectURL(url);
  }

  clear() {
    this.cancelPending();
    if (this.visible) URL.revokeObjectURL(this.visible.src);
    this.visible = undefined;
  }
}
