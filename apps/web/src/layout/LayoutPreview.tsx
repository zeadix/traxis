import { memo, useSyncExternalStore } from "react";
import { getLocale, subscribeLang, t } from "../i18n";
import { PANEL_LABEL, type PanelInstance, type WorkspaceLayout } from "../panels/registry";
import type { DemoId } from "../telemetry/projects";
import { PreviewSheet, accent, ink, paper, signal } from "../ui/PreviewSheet";
import { previewPanels, type PreviewPanel } from "./previewArt";

// Line drawings describe panel types only. They never sample an open recording.
function Instrument({panel:{type,settings},project}: {panel:PanelInstance; project?: DemoId}) {
  if(type==="joints" && settings?.jointDiagram==="body") return <g strokeLinecap="round" strokeWidth="5">
    <path d="M20 27 31 16 44 15H56L69 30 80 18M50 15V33L37 42 32 52M50 33 62 41 67 52"/>
    <circle cx="50" cy="7" r="5" fill={accent} stroke="none"/>
    <path d="M42 17H58M44 32H56" stroke={accent}/>
    <path d="M30 52H36M65 52H71" stroke={signal}/>
  </g>;
  if(type==="joints" && settings?.jointDiagram==="arm")return <Arm/>;
  switch (type) {
    case "demoCockpit":
      if(settings?.steeringControl==="handlebar")return <g strokeLinecap="round" strokeWidth="6">
        <path d="M8 16H28L39 36H61L72 16H92"/>
        <path d="M7 16H22M78 16H93" stroke={accent} strokeWidth="10"/>
        <circle cx="50" cy="36" r="9" fill={paper} stroke={signal}/>
      </g>;
      return <g transform="rotate(-24 50 28)">
        <rect x="27" y="5" width="46" height="46" rx={settings?.steeringControl==="square"?10:23} stroke={accent} strokeWidth="6"/>
        <path d="M28 23L50 28 72 23M50 28V50" strokeWidth="5"/>
        <circle cx="50" cy="28" r="7" fill={signal} stroke={paper}/>
      </g>;
    case "demoChassis": case "proR5":
      return <>
        <rect x="31" y="7" width="38" height="42" rx="6" fill={paper}/>
        <path d={project==="tracked"?"M22 6V50M78 6V50":"M22 7V24M22 32V49M78 7V24M78 32V49"} stroke={accent} strokeWidth="10"/>
        <path d="M45 37L57 16M45 20L57 16 61 28" stroke={signal} strokeWidth="5"/>
      </>;
    case "proC3":
      return <>
        <path d="M4 28H96M26 7V49M74 7V49" strokeOpacity=".3"/>
        <circle cx="26" cy="28" r="20"/><circle cx="74" cy="28" r="20"/>
        <circle cx="18" cy="21" r="6" fill={accent} stroke={accent}/>
        <circle cx="84" cy="31" r="6" fill={signal} stroke={signal}/>
      </>;
    case "proM2":
      return <>
        <path d="M50 4Q28 15 35 40H65Q72 15 50 4Z" fill={accent} fillOpacity=".18"/>
        <path d={project==="harbor-ais"?"M42 24H58M50 41L57 54":"M42 24H58M40 47V54M60 47V54"} stroke={accent} strokeWidth="6"/>
        <path d="M28 7Q9 24 19 44M72 7Q91 24 81 44" stroke={signal} strokeWidth="5"/>
      </>;
    case "proR1": {
      const rows = project==="biped" ? [28] : project==="hexapod" ? [9,28,47] : [10,46];
      return <>
        <rect x="37" y="8" width="26" height="40" rx="8" fill={accent} fillOpacity=".2"/>
        {rows.map(y=><g key={y}>
          <path d={`M17 ${y}L37 ${14+y/2}M83 ${y}L63 ${14+y/2}`}/>
          <circle cx="17" cy={y} r="5" fill={accent}/><circle cx="83" cy={y} r="5" fill={accent}/>
        </g>)}
        <path d="M44 22 50 16 56 22" stroke={signal}/>
      </>;
    }
    case "proR6":
      return <>
        <g transform="translate(1 13) scale(.55)"><Arm/></g>
        <g transform="translate(99 13) scale(-.55 .55)"><Arm/></g>
      </>;
    case "scene3d":
      return <>
        <path d="M6 40 49 20 94 40 50 55Z M29 30 72 49M28 48 70 30" stroke={signal} strokeWidth="1.7"/>
        <path d="M27 14 50 4 73 14 73 37 50 48 27 37Z" fill={paper}/>
        <path d="M50 25 73 14V37L50 48Z" fill={accent} fillOpacity=".35"/>
        <path d="M27 14 50 25V48M39 9 62 19" stroke={accent}/>
      </>;
    case "plot": case "jointplot": case "wrench": case "audio": case "signals":
    case "demoPower": case "demoJointCurve": case "demoVelocity": case "demoWrench":
      return <>
        <path d="M5 43C19 43 18 17 32 17S40 39 53 39 66 9 77 9 88 17 95 17" stroke={accent}/>
        <path d="M5 25H21L33 37H43L58 17H69L82 38H95" stroke={signal}/>
        <path d="M53 4V52" strokeWidth="1.5" strokeDasharray="3 4"/>
        <circle cx="53" cy="39" r="3.6" fill={paper} stroke={accent}/>
      </>;
    case "demoArm": case "gripper": case "endpose": case "proR8":
      return <Arm/>;
    case "image": case "video": case "wall": case "proA4": case "demoTracking":
      return <>
        <path d="M12 48 38 5H62L88 48Z" fill={accent} fillOpacity=".12"/>
        <path d="M50 8V48" strokeDasharray="6 7" stroke={signal}/>
        <path d="M25 32H45V44H25Z M56 13H70V22H56Z" fill={paper} stroke={accent}/>
      </>;
    case "map": case "toolpath": case "navigation": case "trajectory": case "demoPath":
    case "proA2": case "proM3": case "proR3":
      return <>
        <path d="M6 18H40L48 5M37 51 60 29H94M14 4 23 48M66 6 79 51" strokeOpacity=".17" strokeWidth="5"/>
        <path d="M12 42H36L61 14H82" stroke={accent} strokeWidth="4"/>
        <circle cx="12" cy="42" r="5" fill={paper} stroke={signal}/>
        <path d="M77 6 93 14 77 22 80 14Z" stroke={signal} fill={signal}/>
      </>;
    case "gauge": case "demoGauges": case "demoImu":
    case "proA1": case "proC4": case "proM1": case "robotstate":
      return <>
        <path d="M21 44A29 29 0 0 1 79 44" strokeWidth="6" strokeOpacity=".18"/>
        <path d="M21 44A29 29 0 0 1 58 16" strokeWidth="6" stroke={accent}/>
        <path d="M50 44 67 22"/><circle cx="50" cy="44" r="4.5" fill={signal}/>
      </>;
    case "driveTimeline": case "states": case "episode": case "demoBattery": case "demoCells": case "proR2":
      return <g strokeWidth="8" strokeLinecap="butt">
        <path d="M8 12H36M47 12H80M24 28H57M72 28H93M8 44H25M40 44H61" stroke={accent}/>
        <path d="M8 28H18M86 12H93M66 44H88" stroke={signal}/>
      </g>;
    case "proR4": case "proR7": case "demoWheels":
      return <>
        <path d="M19 37 37 9 83 18 65 46Z" fill={signal} fillOpacity=".14" stroke={signal}/>
        {[[19,37],[37,9],[83,18],[65,46]].map(([x,y])=>
          <circle key={x} cx={x} cy={y} r="5" fill={paper} stroke={accent}/>)}
        <path d="M46 27H56M51 22V32"/>
      </>;
    case "proM4": case "proM5":
      return <>
        <path d="M5 10H95M35 11 50 41 65 11" stroke={accent}/>
        <path d="M5 28Q33 54 53 37T95 22" stroke={signal} strokeWidth="4"/>
        <path d="M26 12Q50 48 74 12" stroke={accent} strokeDasharray="3 5"/>
      </>;
    default:
      return <g strokeWidth="5">
        <path d="M10 11H25M10 28H25M10 45H25" stroke={signal}/>
        <path d="M37 11H86M37 28H63M37 45H74" stroke={accent}/>
      </g>;
  }
}

function Arm() {
  return <>
    <path d="M9 49H51 M30 47 24 24 51 8 73 21V34" strokeWidth="8"/>
    <path d="M65 42V34H81V42" stroke={signal} strokeWidth="4"/>
    <circle cx="24" cy="24" r="7" fill={accent} stroke={paper}/>
    <circle cx="51" cy="8" r="7" fill={accent} stroke={paper}/>
  </>;
}

function Panel({area,layout,compact,project}: {area: PreviewPanel; layout: WorkspaceLayout; compact: boolean; project?: DemoId}) {
  const {x,y,width,height,id,tabs,active} = area;
  const type = layout.windows[id]?.type;
  const w = width-5, h = height-5;
  if (w<1 || h<1 || !type) return null;
  const bar = Math.min(compact?10:15,h*.3);
  const tabWidth = Math.min(52,(w-6)/tabs.length);
  const wheel = (key:string) => layout.windows[key].type==="demoCockpit" && layout.windows[key].settings?.steeringFocus===true;
  const label = (key:string) => t(wheel(key)?"demo.steeringWheel":PANEL_LABEL[layout.windows[key].type]);
  const name = label(id);
  const textFits = !compact && bar>=13 && tabs.length===1 && w>=name.length*10+17;
  const stretch = type==="plot" || type==="jointplot" || type==="states" || type==="proR2";
  return <g transform={`translate(${x+2.5} ${y+2.5})`} data-panel-preview={type} data-stack={tabs.length>1}>
    <title>{tabs.map(label).join(" · ")}</title>
    <rect width={w} height={h} rx="3" fill={paper} fillOpacity=".87" stroke={ink} strokeWidth={compact?2.6:1.6}/>
    <rect width={w} height={bar} rx="2" fill={accent} fillOpacity=".14"/>
    {textFits ? <text x="6" y="11" fill={ink} fontSize="10">{name}</text> :
      tabWidth>2 && bar>4 && tabs.map((key,i)=>
        <rect key={key} x={3+i*tabWidth} y={bar*.32} width={tabWidth-2} height={bar*.36} rx="1.5"
          fill={active===i?accent:ink} fillOpacity={active===i?1:.25}/>)}
    {w>16 && h-bar>10 && <svg x="3" y={bar+1} width={w-6} height={h-bar-3}
      viewBox="0 0 100 56" preserveAspectRatio={stretch?"none":"xMidYMid meet"}
      fill="none" stroke={ink} strokeWidth={compact?5:3}>
      <Instrument panel={layout.windows[id]} project={project}/>
    </svg>}
  </g>;
}

export const LayoutPreview = memo(function LayoutPreview({ layout, label, compact=false, project }: {
  layout?: WorkspaceLayout; label?: string; compact?: boolean; project?: DemoId;
}) {
  useSyncExternalStore(subscribeLang, getLocale);
  const panels = previewPanels(layout?.tree ?? null);
  return <PreviewSheet label={label}>
    {layout && panels.length ? <g transform={compact?"translate(5 3) scale(.966 .96)":"translate(13 7) scale(.913 .91)"}>
      {panels.map(area=><Panel key={area.id} area={area} layout={layout} compact={compact} project={project}/>)}
    </g> : <g strokeWidth="3" stroke={ink} fill="none">
      <path d="M98 66 150 39 202 66 150 93Z" fill={accent} fillOpacity=".12"/>
      <path d="M98 80 150 107 202 80" stroke={accent}/>
      <path d="M98 94 150 121 202 94" stroke={signal}/>
    </g>}
  </PreviewSheet>;
});
