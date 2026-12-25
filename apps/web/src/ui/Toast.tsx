/**
 * Toast（U8）：轻量的操作结果反馈（右下角，自动消失）。
 *
 * 模块级 emitter：任何地方 toast("…") 即可，宿主 <ToastHost/> 渲染在 App 根部。
 * 只承载"操作结果"（成功/失败），不承载需要用户处理的长文——那类信息进面板。
 */
import { useEffect, useState } from "react";
import { Icon, type IconName } from "./Icon";

export type ToastKind = "ok" | "danger" | "info";

interface ToastItem {
  id: number;
  kind: ToastKind;
  text: string;
}

type Listener = (t: ToastItem) => void;
const listeners = new Set<Listener>();
let seq = 1;

export function toast(text: string, kind: ToastKind = "info"): void {
  const item: ToastItem = { id: seq++, kind, text };
  for (const fn of listeners) fn(item);
}

const KIND_ICON: Record<ToastKind, IconName> = { ok: "check", danger: "warning", info: "info" };

export function ToastHost() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => {
    const on = (t: ToastItem) => {
      setItems((cur) => [...cur.slice(-3), t]); // 最多同时 4 条
      window.setTimeout(() => setItems((cur) => cur.filter((x) => x.id !== t.id)), 4200);
    };
    listeners.add(on);
    return () => {
      listeners.delete(on);
    };
  }, []);
  if (items.length === 0) return null;
  return (
    <div className="xv-toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`xv-toast xv-toast--${t.kind}`}>
          <Icon name={KIND_ICON[t.kind]} size={13} />
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}
