/**
 * Plot 面板游标同步：悬停任意 Plot，其余 Plot 同一时刻画联动竖线。
 *
 * 发布的是"时间"而不是像素 x——各面板宽度/边距不同，接收方按自己的
 * 坐标系换算。不经过 React state（ref + 直绘），避免拖动游标时全树重渲染。
 */

export interface PlotCursorMsg {
  /** 发布方面板 id（useId），接收方据此忽略自己的消息 */
  source: string;
  /** 游标处的包时间（ns） */
  t: number;
}

type Listener = (msg: PlotCursorMsg | null) => void;
const listeners = new Map<string, Listener>();

export function publishPlotCursor(msg: PlotCursorMsg | null): void {
  for (const [id, fn] of listeners) {
    if (msg && id === msg.source) continue;
    fn(msg);
  }
}

export function subscribePlotCursor(id: string, fn: Listener): () => void {
  listeners.set(id, fn);
  return () => {
    listeners.delete(id);
  };
}

/** 当前订阅方 id（调试/e2e 用）。 */
export function plotSyncIds(): string[] {
  return [...listeners.keys()];
}
