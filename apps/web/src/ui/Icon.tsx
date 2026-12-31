/**
 * 图标集：内联 SVG，不引图标库。
 *
 * 统一格律：16×16 网格，1.5 描边，线端与转角圆化，不填充。颜色跟随文字（currentColor）。
 * 界面里不要再用 emoji 或几何字符当图标——它们在不同系统上字形不一、粗细不一，也没法跟随主题。
 *
 * 图标只表意，不承载信息本身：按钮上图标旁边要有文字，只有图标的按钮必须有无障碍名称（aria-label）。
 */
import type { ReactNode, SVGProps } from "react";

export type IconName =
  | `ext-icon:${string}`
  | "home"
  | "keyboard"
  | "undo"
  | "redo"
  | "timeline"
  | "grid"
  | "ground-grid"
  | "settings"
  | "record-device"
  | "history"
  | "folder-open"
  | "link"
  | "stop"
  | "compare"
  | "sun"
  | "moon"
  | "play"
  | "pause"
  | "skip-back"
  | "skip-forward"
  | "loop"
  | "replay"
  | "check"
  | "close"
  | "plus"
  | "box"
  | "eraser"
  | "follow"
  | "sync"
  | "arrows-up-down"
  | "trash"
  | "ruler"
  | "cube"
  | "plan"
  | "target"
  | "info"
  | "book-open"
  | "sliders"
  | "maximize"
  | "restore"
  | "expand"
  | "warning"
  | "chevron-down"
  | "collapse-all"
  | "expand-all"
  | "detach"
  | "chevron-right"
  | "download"
  | "video"
  | "braces"
  | "line-chart"
  | "image"
  | "list"
  | "table"
  | "gauge"
  | "activity"
  | "layers"
  | "frames"
  | "cloud-points"
  | "waveform"
  | "globe"
  | "map"
  | "minus"
  | "compass"
  | "route"
  | "search"
  | "copy";

const ICONS: Record<Exclude<IconName,`ext-icon:${string}`>, ReactNode> = {
  home: <path d="m1.7 7 6.3-5.4L14.3 7v7H10V9.6H6V14H1.7z"/>,
  keyboard: <><rect x="1" y="3" width="14" height="10" rx="1.5"/><path d="M4 6h.1M6.6 6h.1M9.3 6h.1M12 6h.1M4 8.3h.1M6.6 8.3h.1M9.3 8.3h.1M12 8.3h.1M5 10.8h6"/></>,
  undo: <path d="M6 2.8 2 6.6l4 3.6M2.5 6.6H10a4 4 0 0 1 4 4v2.6"/>,
  redo: <path d="m10 2.8 4 3.8-4 3.6M13.5 6.6H6a4 4 0 0 0-4 4v2.6"/>,
  timeline: <path d="M5 3h9M2 8h9M6 13h8"/>,
  grid: <path d="M2 2h4.5v4.5H2zM9.5 2H14v4.5H9.5zM2 9.5h4.5V14H2zm7.5 0H14V14H9.5z"/>,
  "ground-grid": <path strokeWidth="1.2" d="M4.2 3.5h7.6l3.4 9H.8zM6.7 3.5l-1.1 9m3.7-9 1.1 9M3.3 6h9.4M2.2 9h11.6"/>,
  settings: <>
    <path strokeWidth="1.15" d="M6.6 1.5h2.8l.45 1.65 1.1.65 1.7-.4 1.4 2.4-1.25 1.3v1.8l1.25 1.3-1.4 2.4-1.7-.4-1.1.65-.45 1.65H6.6l-.45-1.65-1.1-.65-1.7.4-1.4-2.4 1.25-1.3V7.1L1.95 5.8l1.4-2.4 1.7.4 1.1-.65Z"/>
    <circle cx="8" cy="8" r="2.2" strokeWidth="1.15"/>
  </>,
  "record-device": <>
    <path d="M5 1.5H3a1.5 1.5 0 0 0-1.5 1.5v2m9.5-3.5h2A1.5 1.5 0 0 1 14.5 3v2M1.5 11v2A1.5 1.5 0 0 0 3 14.5h2m6 0h2a1.5 1.5 0 0 0 1.5-1.5v-2"/>
    <circle cx="8" cy="8" r="3.3" fill="var(--xv-danger)" stroke="none"/>
  </>,
  history: <path d="M1.5 2v3.75h3.75M2 5.6A6.3 6.3 0 1 1 2 10m6-6v4l2.8 1.7"/>,
  globe: <><circle cx="8" cy="8" r="6.3"/><ellipse cx="8" cy="8" rx="2.7" ry="6.3"/><path d="M1.7 8h12.6"/></>,
  map: <path d="M1.5 3.5 6 1.7l4 1.9 4.5-1.8v10.7L10 14.3l-4-1.9-4.5 1.8zM6 2v10.2M10 3.8V14" />,
  minus: <path d="M3 8h10" />,
  compass: <><circle cx="8" cy="8" r="6.5"/><path d="m11 5-1.7 4.3L5 11l1.7-4.3z"/></>,
  frames: <>
    <rect x="6" y="1.5" width="4" height="4" rx="1"/>
    <path d="M8 5.5v2.8M3.5 10.5V8.3h9v2.2"/>
    <rect x="1.5" y="10.5" width="4" height="4" rx="1"/>
    <rect x="10.5" y="10.5" width="4" height="4" rx="1"/>
  </>,
  "cloud-points": <g fill="currentColor" stroke="none">
    {[[3,5],[8,2.5],[13,5],[3,10.5],[8,13],[13,10.5],[8,8],[5.5,6.5],[10.5,6.5],[8,10.5]].map(([x,y],i)=>
      <circle key={i} cx={x} cy={y} r={i < 7 ? 1.2 : .75} />)}
  </g>,
  waveform: <path d="M2 7v2m3-5v8m3-10v12m3-9v6m3-4v2" />,
  restore: <><path d="M5.5 3V1.5H14.5V10.5H13" /><rect x="1.5" y="5.5" width="9" height="9" rx=".5" /></>,
  copy: <><path d="M5.5 3V1.5H14.5V10.5H13" /><rect x="1.5" y="5.5" width="9" height="9" rx=".5" /></>,
  download: (
    <>
      <path d="M2.5 10.5v2a1.5 1.5 0 0 0 1.5 1.5h8a1.5 1.5 0 0 0 1.5-1.5v-2" />
      <path d="M8 2.5v7.5" />
      <path d="M5.5 7.5 8 10l2.5-2.5" />
    </>
  ),
  "folder-open": (
    <>
      <path d="M1.5 13V5a1 1 0 0 1 1-1h3.3l1.5 1.5h5.2a1 1 0 0 1 1 1V7" />
      <path d="M13.3 8.2H3.7a.6.6 0 0 0-.57.42l-1.45 4a.6.6 0 0 0 .57.78h9.6a.6.6 0 0 0 .57-.42l1.45-4a.6.6 0 0 0-.57-.78Z" />
    </>
  ),
  // 链环：两个扣在一起的环
  link: (
    <>
      <path d="M6.6 9.4l2.8-2.8" />
      <path d="M7.2 5.2l1.1-1.1a2.4 2.4 0 0 1 3.4 3.4l-1.1 1.1" />
      <path d="M8.8 10.8l-1.1 1.1a2.4 2.4 0 0 1-3.4-3.4l1.1-1.1" />
    </>
  ),
  // 实心方块：通行的停止符号
  stop: <rect x="4.5" y="4.5" width="7" height="7" rx="1" fill="currentColor" stroke="none" />,
  // 一分为二的窗格：对比
  compare: (
    <>
      <rect x="2" y="3.5" width="12" height="9" rx="1" />
      <path d="M8 3.5v9" />
    </>
  ),
  sun: (
    <>
      <circle cx="8" cy="8" r="2.75" />
      <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" />
    </>
  ),
  moon: <path d="M13.2 9.6A5.5 5.5 0 0 1 6.4 2.8a5.5 5.5 0 1 0 6.8 6.8Z" />,
  play: <path d="M5 3.3v9.4a.5.5 0 0 0 .77.42l7.4-4.7a.5.5 0 0 0 0-.84l-7.4-4.7A.5.5 0 0 0 5 3.3Z" />,
  pause: <path d="M5.5 3.5v9M10.5 3.5v9" />,
  "skip-back": (
    <>
      <path d="M4 3.5v9" />
      <path d="M12.5 3.9v8.2a.5.5 0 0 1-.8.4L6.2 8.4a.5.5 0 0 1 0-.8l5.5-4.1a.5.5 0 0 1 .8.4Z" />
    </>
  ),
  "skip-forward": (
    <>
      <path d="M12 3.5v9" />
      <path d="M3.5 3.9v8.2a.5.5 0 0 0 .8.4l5.5-4.1a.5.5 0 0 0 0-.8L4.3 3.5a.5.5 0 0 0-.8.4Z" />
    </>
  ),
  // 首尾相接的两个箭头：循环
  loop: (
    <>
      <path d="M3 8V7a3 3 0 0 1 3-3h7" />
      <path d="M10.5 1.5 13 4l-2.5 2.5" />
      <path d="M13 8v1a3 3 0 0 1-3 3H3" />
      <path d="M5.5 14.5 3 12l2.5-2.5" />
    </>
  ),
  // 逆时针的单个箭头：从头重放
  replay: (
    <>
      <path d="M3 8a5 5 0 1 1 1.46 3.54" />
      <path d="M3 13.5V10h3.5" />
    </>
  ),
  check: <path d="M3 8.5l3.2 3.2L13 4.8" />,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  plus: <path d="M8 3v10M3 8h10" />,
  // 虚线框：标注时在图像上画的框
  box: <rect x="2.5" y="4" width="11" height="8" rx=".5" strokeDasharray="2.5 2" />,
  eraser: (
    <>
      <path d="M3 10 8.5 4.5l3 3L6 13Z" />
      <path d="M6.9 6.1l3 3" />
      <path d="M9.5 13H14" />
    </>
  ),
  // 箭头指向竖线：跟随播放头
  follow: (
    <>
      <path d="M2.5 8h8" />
      <path d="M7.5 4.5 11 8l-3.5 3.5" />
      <path d="M13.5 3v10" />
    </>
  ),
  // 一对回环箭头：同步
  sync: (
    <>
      <path d="M3 8a5 5 0 0 1 8.54-3.54L13 6" />
      <path d="M13 2.5V6H9.5" />
      <path d="M13 8a5 5 0 0 1-8.54 3.54L3 10" />
      <path d="M3 13.5V10h3.5" />
    </>
  ),
  "arrows-up-down": (
    <>
      <path d="M5 3.5v9M3 10.5l2 2 2-2" />
      <path d="M11 12.5v-9M9 5.5l2-2 2 2" />
    </>
  ),
  trash: (
    <>
      <path d="M2.5 4.5h11" />
      <path d="M6 4.5V3.2a.7.7 0 0 1 .7-.7h2.6a.7.7 0 0 1 .7.7v1.3" />
      <path d="M4 4.5l.6 8.6a1 1 0 0 0 1 .94h4.8a1 1 0 0 0 1-.94l.6-8.6" />
      <path d="M6.7 7.5v3.3M9.3 7.5v3.3" />
    </>
  ),
  ruler: (
    <>
      <path d="M1.8 10.6 10.6 1.8a1 1 0 0 1 1.4 0l2.2 2.2a1 1 0 0 1 0 1.4L5.4 14.2a1 1 0 0 1-1.4 0l-2.2-2.2a1 1 0 0 1 0-1.4Z" />
      <path d="M6.2 6.2l1.3 1.3M8.4 4l1.3 1.3M4 8.4l1.3 1.3" />
    </>
  ),
  cube: (
    <>
      <path d="M8 1.8 14 5v6l-6 3.2L2 11V5Z" />
      <path d="M2 5l6 3.2L14 5" />
      <path d="M8 8.2v6" />
    </>
  ),
  // 带十字线的方格：俯视（2D）
  plan: (
    <>
      <rect x="3" y="3" width="10" height="10" rx="1" />
      <path d="M8 3v10M3 8h10" />
    </>
  ),
  // 十字准星：回中
  target: (
    <>
      <circle cx="8" cy="8" r="4.5" />
      <path d="M8 1v2.3M8 12.7V15M1 8h2.3M12.7 8H15" />
      <circle cx="8" cy="8" r=".6" />
    </>
  ),
  "book-open": <path d="M8 3.5C6 2.2 3.6 2 1.5 2.5v10c2.2-.5 4.5-.3 6.5 1 2-1.3 4.3-1.5 6.5-1v-10c-2.1-.5-4.5-.3-6.5 1v10" />,
  info: (
    <>
      <circle cx="8" cy="8" r="6.5" />
      <path d="M8 7.4v3.8" />
      <path d="M8 5.1v.1" />
    </>
  ),
  // 三根滑杆：设置
  sliders: (
    <>
      <path d="M2 4.5h12M2 8h12M2 11.5h12" />
      <circle cx="10.5" cy="4.5" r="1.7" />
      <circle cx="5.5" cy="8" r="1.7" />
      <circle cx="8.5" cy="11.5" r="1.7" />
    </>
  ),
  maximize: (
    <path d="M2 6V3.5A1.5 1.5 0 0 1 3.5 2H6M10 2h2.5A1.5 1.5 0 0 1 14 3.5V6M14 10v2.5a1.5 1.5 0 0 1-1.5 1.5H10M6 14H3.5A1.5 1.5 0 0 1 2 12.5V10" />
  ),
  // 向四角张开的箭头：适应 / 放大
  expand: (
    <>
      <path d="M9.5 2.5h4v4" />
      <path d="M13.5 2.5 9 7" />
      <path d="M6.5 13.5h-4v-4" />
      <path d="M2.5 13.5 7 9" />
    </>
  ),
  warning: (
    <>
      <path d="M7.3 2.6a.8.8 0 0 1 1.4 0l6.3 10a.8.8 0 0 1-.7 1.2H1.7a.8.8 0 0 1-.7-1.2Z" />
      <path d="M8 6.2v3.6" />
      <path d="M8 12.2v.1" />
    </>
  ),
  // 从窗格里出去的箭头：拆出
  detach: (
    <>
      <path d="M9.5 2.5h4v4" />
      <path d="M13.5 2.5 8 8" />
      <path d="M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" />
    </>
  ),
  "chevron-down": <path d="M4 6l4 4 4-4" />,
  "collapse-all": <path d="m4 2 4 4 4-4M4 14l4-4 4 4" />,
  "expand-all": <path d="m4 6 4-4 4 4M4 10l4 4 4-4" />,
  "chevron-right": <path d="M6 4l4 4-4 4" />,
  // ---- 面板库（U2）：每类面板一个形似图标 ----
  video: (
    <>
      <rect x="1.5" y="4" width="9" height="8" rx="1.5" />
      <path d="M10.5 8.5 14 11V5l-3.5 2.5v1z" />
    </>
  ),
  braces: (
    <>
      <path d="M6 2.5c-1.5 0-2 .8-2 2V6c0 1-.7 1.7-1.5 2 .8.3 1.5 1 1.5 2v1.5c0 1.2.5 2 2 2" />
      <path d="M10 2.5c1.5 0 2 .8 2 2V6c0 1 .7 1.7 1.5 2-.8.3-1.5 1-1.5 2v1.5c0 1.2-.5 2-2 2" />
    </>
  ),
  "line-chart": (
    <>
      <path d="M2.5 2.5v11h11" />
      <path d="M4.5 10.5l2.5-3 2 1.5 3.5-4.5" />
    </>
  ),
  image: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <circle cx="5.5" cy="6.5" r="1.1" />
      <path d="M4 11.5l2.5-2.5 2 2 2-2 1.5 1.5" />
    </>
  ),
  list: (
    <>
      <path d="M5.5 4h8" />
      <path d="M5.5 8h8" />
      <path d="M5.5 12h8" />
      <path d="M2.8 4h.1M2.8 8h.1M2.8 12h.1" strokeWidth={2.2} />
    </>
  ),
  table: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="1" />
      <path d="M2 6.5h12" />
      <path d="M6.5 6.5V13" />
      <path d="M10.5 6.5V13" />
    </>
  ),
  gauge: (
    <>
      <path d="M3 11.5a5 5 0 0 1 10 0" />
      <path d="M8 11.5 10.5 8" />
      <circle cx="8" cy="11.5" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
  activity: <path d="M2 8.5h3L6.5 5l3 6 1.5-2.5H14" />,
  layers: (
    <>
      <path d="M8 2.5 14 5.5 8 8.5 2 5.5 8 2.5z" />
      <path d="M3.5 8.2 8 10.5l4.5-2.3" />
      <path d="M3.5 10.9 8 13.2l4.5-2.3" />
    </>
  ),
  route: (
    <>
      <circle cx="4" cy="12" r="1.6" />
      <circle cx="12" cy="4" r="1.6" />
      <path d="M5.6 12H9a2.2 2.2 0 0 0 2.2-2.2V5.8" />
    </>
  ),
  search: (
    <>
      <circle cx="7.3" cy="7.3" r="4.2" />
      <path d="M10.5 10.5 13.8 13.8" />
    </>
  ),
};

/** 全部图标名（给总览页与文档用） */
export const ICON_NAMES = Object.keys(ICONS) as IconName[];

const paths=new Map<string,string>();
export function syncPluginIcons(rows:{uid:string;path?:string}[]){
  paths.clear();
  for(const row of rows)if(row.path)paths.set("ext-icon:"+row.uid,row.path);
}
export function resolveIcon(ext:string,icon?:string):IconName{
  const custom="ext-icon:"+ext+"/"+icon;
  return paths.has(custom)?custom as IconName:ICON_NAMES.find(n=>n===icon)??"box";
}
export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "name"> {
  name: IconName;
  /** 边长（像素）。工具条里默认 14 */
  size?: number;
}

export function Icon({ name, size = 14, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {paths.has(name)?<path d={paths.get(name)}/>:ICONS[name as keyof typeof ICONS]}
    </svg>
  );
}
