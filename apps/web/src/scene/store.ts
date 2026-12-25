import type { ScenePaint } from "./appearance";
/**
 * 实体语义（对齐 foxglove 3D 面板）：
 * - 同 topic 下同 id 的新实体替换旧实体（id 缺省按消息内序号合成稳定 id）；
 * - deletions：MATCHING_ID=0 删除指定 id，ALL=1 删除本 topic 全部实体；
 * - lifetime（纳秒）：实体过期（playhead 越过 timestamp+lifetime）自动移除；
 * - frame_locked / frame_id / metadata：记录但 v1 不参与变换（无 TF）；
 * - 播放头倒退（seek）时清空重建（与官方 seek 后重新累积行为一致）。
 *
 * 拉模型：面板每帧用 raw_message 取"播放头前最新消息"，把 logTime > 上次已应用
 * logTime 的消息 apply 进 store；倒退检测触发 reset。
 */
import { parseSceneUpdate, type ParsedScene, type SceneEntity, type FrameResolver, type ParseVisibility, type ModelResolver } from "./parse";

export interface StoredEntity {
  /** 合成稳定 id：显式 id 或 `${logTimeNs}#${index}` */
  id: string;
  /** 消息 logTime（纳秒），lifetime 判断基准 */
  timestampNs: number;
  /** 过期时刻（纳秒）；0 = 永不过期（保留至替换/删除） */
  expireNs: number;
  frameId: string;
  frameLocked: boolean;
  /** 原始 entity JSON（渲染时再 parse） */
  entity: unknown;
}

/**foxglove.SceneEntityDeletionType */
export const DELETION_MATCHING_ID = 0;
export const DELETION_ALL = 1;

function toNs(t: { sec?: number; nsec?: number } | undefined): number {
  if (!t) return 0;
  return (t.sec ?? 0) * 1e9 + (t.nsec ?? 0);
}

export class EntityStore {
  private entities = new Map<string, StoredEntity>();
  /** 最近一次 apply 的消息 logTime（单调性检测） */
  lastAppliedLogTime = -1;
  /** 累计应用的消息条数（诊断用） */
  appliedCount = 0;
  // A replacement or deletion can leave an earlier deadline here. Recheck
  // it once when due instead of scanning every entity on every clock tick.
  nextExpiryNs = Infinity;

  reset() {
    this.entities.clear();
    this.nextExpiryNs = Infinity;
    this.lastAppliedLogTime = -1;
    this.appliedCount = 0;
  }

  /**
   * 应用一条 SceneUpdate 消息。
   * @param parsed parseSceneUpdate 之外的原始 JSON（需要 entity 级字段）
   * @param logTimeNs 消息 logTime
   */
  apply(update: {
    entities?: {
      id?: string;
      frame_id?: string;
      lifetime?: { sec?: number; nsec?: number };
      frame_locked?: boolean;
      [k: string]: unknown;
    }[];
    deletions?: { type?: number; id?: string; timestamp?: { sec?: number; nsec?: number } }[];
  }, logTimeNs: number): boolean {
    // 乱序/重复消息跳过；倒退由调用方 reset
    if (logTimeNs <= this.lastAppliedLogTime) return false;
    this.lastAppliedLogTime = logTimeNs;
    this.appliedCount += 1;

    for (const d of update.deletions ?? []) {
      if ((d.type ?? DELETION_MATCHING_ID) === DELETION_ALL) {
        this.entities.clear();
        this.nextExpiryNs = Infinity;
      } else if (d.id !== undefined) {
        this.entities.delete(d.id);
      }
    }

    const list = update.entities ?? [];
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      const id = e.id ?? `${logTimeNs}#${i}`;
      const ts = toNs(e.timestamp as { sec?: number; nsec?: number } | undefined) || logTimeNs;
      const life = toNs(e.lifetime as { sec?: number; nsec?: number } | undefined);
      if (life > 0) this.nextExpiryNs = Math.min(this.nextExpiryNs, ts + life);
      this.entities.set(id, {
        id,
        timestampNs: ts,
        expireNs: life > 0 ? ts + life : 0,
        frameId: e.frame_id ?? "",
        frameLocked: e.frame_locked ?? false,
        entity: e,
      });
    }
    return true;
  }

  /** 移除过期实体（playheadNs 为当前时间）。 */
  expire(nowNs: number): boolean {
    if (nowNs <= this.nextExpiryNs) return false;
    const before = this.entities.size;
    this.nextExpiryNs = Infinity;
    for (const [id, e] of this.entities) {
      if (e.expireNs <= 0) continue;
      if (nowNs > e.expireNs) this.entities.delete(id);
      else this.nextExpiryNs = Math.min(this.nextExpiryNs, e.expireNs);
    }
    return this.entities.size !== before;
  }

  /** 是否存在 frame_id ≠ fixed 的实体（此类通道的场景随 TF 变化，缓存需失效）。 */
  hasForeignFrame(fixed: string): boolean {
    for (const e of this.entities.values()) {
      if (e.frameId !== fixed) return true;
    }
    return false;
  }

  size(): number {
    return this.entities.size;
  }

  ids(): string[] {
    return [...this.entities.keys()];
  }

  /**
   * 汇总当前全部实体为一条 ParsedScene（复用 parse.ts 的几何展开）。
   * resolveFrame：frame_id → 帧变换（TF 树求值），缺省按原样绘制。
   */
  buildScene(resolveFrame?: FrameResolver, visibility?: ParseVisibility, resolveModel?: ModelResolver, renderStyle?: ScenePaint, mapEntity?: (entity:SceneEntity)=>SceneEntity): ParsedScene | null {
    if (this.entities.size === 0) return null;
    const entities = [...this.entities.values()].map((e) => mapEntity ? mapEntity(e.entity as SceneEntity) : e.entity);
    return parseSceneUpdate({ entities } as never, resolveFrame, visibility, resolveModel, renderStyle);
  }
}
