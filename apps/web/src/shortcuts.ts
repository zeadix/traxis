/**
 * 全局快捷键（B6）。一份清单，两处用：快捷键一览窗口按它渲染；e2e 按它核对。
 * 绑定逻辑分布：
 *  - 播放控制（空格、←/→、Home/End）在 App 的全局 keydown（焦点在输入框/时间轴画布时让位）；
 *  - `,` 设置、Ctrl+K 命令面板、`?` 快捷键一览在 Workspace；
 *  - Ctrl+Z / Ctrl+Shift+Z 撤销重做布局、Ctrl+C / Ctrl+V 复制粘贴面板，在 Workspace（W3）；
 *  - Ctrl+O 打开本地文件，Alt+O 打开地址输入框，在 App。
 */

import type { StringKey } from "./i18n";

export const shortcutGroups = ["sc.general", "sc.playback", "sc.workspace"] as const;

export interface ShortcutSpec {
  group: typeof shortcutGroups[number];
  keys?: string;
  action: StringKey;
  /** 生效位置说明（一览里的小字，i18n key） */
  scope?: StringKey;
  /** 按键名本身要翻译的（空格、滚轮）：显示时走这个词表键，二选一 */
  keysKey?: StringKey;
}

export const SHORTCUTS: ShortcutSpec[] = [
  { group: "sc.playback", keysKey: "sc.keySpace", action: "sc.play" },
  { group: "sc.playback", keys: "← / →", action: "sc.step", scope: "sc.shift10" },
  { group: "sc.playback", keys: "Home / End", action: "sc.homeEnd" },
  { group: "sc.workspace", keys: ",", action: "sc.comma" },
  { group: "sc.general", keys: "Ctrl+K", action: "sc.palette" },
  { group: "sc.workspace", keys: "Ctrl+Shift+K", action: "start.quick" },
  { group: "sc.general", keys: "Ctrl+O", action: "sc.ctrlO" },
  { group: "sc.general", keys: "Alt+O", action: "sc.altO" },
  { group: "sc.workspace", keys: "Ctrl+Z", action: "sc.undo" },
  { group: "sc.workspace", keys: "Ctrl+Shift+Z", action: "sc.redo" },
  { group: "sc.workspace", keys: "Ctrl+C", action: "sc.copyPanel", scope: "sc.panelFocus" },
  { group: "sc.workspace", keys: "Ctrl+V", action: "sc.pastePanel", scope: "sc.panelFocus" },
  { group: "sc.general", keys: "?", action: "sc.help" },
  { group: "sc.playback", keysKey: "sc.keyWheelDrag", action: "sc.timeline", scope: "sc.onTimeline" },
];

/** 焦点在这些元素上时，按键属于输入，不触发全局快捷键。 */
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

/** 焦点在时间轴画布上时，方向键/Home/End 由画布自己处理（带 Shift ×10 与夹取），全局不重复触发。 */
export function isTimelineCanvas(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && el.tagName === "CANVAS" && el.classList.contains("xv-timeline");
}

export type WorkspaceShortcut = "palette" | "layouts";
export const workspaceKeyOptions = ["", "j", "k", "m", "u"] as const;
type WorkspaceKey = typeof workspaceKeyOptions[number];
type WorkspaceKeys = Record<WorkspaceShortcut, WorkspaceKey>;
const keyStorage = "traxis.workspace-shortcuts";
let workspaceKeys: WorkspaceKeys = { palette: "", layouts: "" };
try {
  const value = JSON.parse(localStorage.getItem(keyStorage) ?? "{}") as Partial<WorkspaceKeys>;
  for (const id of ["palette", "layouts"] as const) {
    const key = value[id];
    if (workspaceKeyOptions.includes(key ?? "")) workspaceKeys[id] = key ?? "";
  }
  if (workspaceKeys.layouts && workspaceKeys.layouts === workspaceKeys.palette) workspaceKeys.layouts = "";
} catch { /* Invalid preferences use the defaults. */ }
const keyListeners = new Set<() => void>();
export const getWorkspaceKeys = () => workspaceKeys;
export function subscribeWorkspaceKeys(listener: () => void) {
  keyListeners.add(listener);
  return () => { keyListeners.delete(listener); };
}
export function setWorkspaceKey(id: WorkspaceShortcut, key: WorkspaceKey) {
  if (!workspaceKeyOptions.includes(key)) return;
  const other = id === "palette" ? "layouts" : "palette";
  if (key && workspaceKeys[other] === key) return;
  workspaceKeys = { ...workspaceKeys, [id]: key };
  try { localStorage.setItem(keyStorage, JSON.stringify(workspaceKeys)); } catch { /* Session-only preference. */ }
  for (const listener of keyListeners) listener();
}
export const workspaceCustomLabel = (key: string) => "Ctrl+Alt+" + key.toUpperCase();
export function workspaceKeyLabel(id: WorkspaceShortcut) {
  const key = workspaceKeys[id];
  return key ? workspaceCustomLabel(key) : id === "palette" ? "Ctrl+K" : "Ctrl+Shift+K";
}
export function matchesWorkspaceKey(id: WorkspaceShortcut, e: KeyboardEvent) {
  if (!(e.ctrlKey || e.metaKey) || e.repeat || e.isComposing || e.getModifierState("AltGraph")) return false;
  const key = workspaceKeys[id];
  if (key) return e.altKey && !e.shiftKey && e.key.toLowerCase() === key && !isTypingTarget(e.target);
  return !e.altKey && e.shiftKey === (id === "layouts") && e.key.toLowerCase() === "k";
}
