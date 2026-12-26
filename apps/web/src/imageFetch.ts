/**
 * 取一帧图像（图像面板、对比面板共用）。
 *
 * 优先走字节直通：wasm 把 `[u32 头长度][JSON 头][图像字节]` 一次拷贝交出来，图像那一段直接做 Blob。
 * 原先只有 base64 的 JSON：一帧原始图像要先膨胀三分之一、再被 JSON 解析器扫一遍——
 * 1080p 的 rgb8 一帧 6 MB，字符串 8 MB，高帧率相机播放时主线程吃紧。
 * 实时数据源没有字节直通的入口，退回 base64。
 */
import type { XvpPackage } from "./wasm";
import { seekGeneration } from "./playheadStore.ts";
import { joinCameraBatch } from "./gpu/cameraBatch.ts";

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

type Job = {
  frame: ReturnType<typeof readImage>;
  ready: (url: string, info: ImageInfo, decoded: HTMLImageElement) => void;
  failed: (error: unknown) => void;
  playback?: { source: object; tick: number };
  generation: number;
};
type Active = Job & { image: HTMLImageElement; batch?: ReturnType<typeof joinCameraBatch> };

/** During continuous playback, finish one decode while retaining at most
 * the latest pending frame. Explicit seeks and manual inspection preempt it. */
export class ImageSwap {
  private visible?: HTMLImageElement;
  private active?: Active;
  private queued?: Job;

  show(frame: Job["frame"], ready: Job["ready"], failed: Job["failed"], playback?: Job["playback"]) {
    const job = {frame, ready, failed, playback, generation: seekGeneration()};
    const current = this.active;
    if (playback && current && playback.source === current.playback?.source &&
        current.generation === job.generation && frame.info.channel === current.frame.info.channel &&
        frame.info.t >= (this.queued ?? current).frame.info.t) {
      this.queued = job;
      return;
    }
    this.cancelPending();
    this.decode(job);
  }

  private decode(job: Job) {
    if (job.generation !== seekGeneration()) return;
    const { info, bytes } = job.frame;
    const image = new Image();
    const playback = job.playback;
    const active: Active = {
      ...job, image,
      batch: playback && joinCameraBatch(playback.source, playback.tick, info.t, job.generation),
    };
    this.active = active;
    image.src = URL.createObjectURL(new Blob([bytes], { type: imageMime(info.format) }));
    const publish = () => {
      if (this.active !== active) return;
      if (job.generation !== seekGeneration()) return this.cancelPending();
      const previous = this.visible;
      this.visible = image;
      this.active = undefined;
      const queued = this.takeQueued();
      try {
        job.ready(image.src, info, image);
      } finally {
        if (previous) URL.revokeObjectURL(previous.src);
        if (queued && !this.active && this.visible === image) this.decode(queued);
      }
    };
    void image.decode().then(() => {
      if (this.active !== active) return;
      if (active.batch) active.batch.ready(publish);
      else publish();
    }, error => {
      if (this.active !== active) return;
      this.active = undefined;
      active.batch?.cancel();
      URL.revokeObjectURL(image.src);
      const queued = this.takeQueued();
      if (queued) this.decode(queued);
      else if (job.generation === seekGeneration()) job.failed(error);
    });
  }

  private takeQueued() {
    const next = this.queued;
    this.queued = undefined;
    return next;
  }

  cancelPending() {
    this.queued = undefined;
    const pending = this.active;
    if (!pending) return;
    this.active = undefined;
    pending.batch?.cancel();
    const url = pending.image.src;
    pending.image.removeAttribute("src");
    URL.revokeObjectURL(url);
  }

  clear() {
    this.cancelPending();
    if (this.visible) URL.revokeObjectURL(this.visible.src);
    this.visible = undefined;
  }
}
