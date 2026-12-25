import type { MosaicNode } from "../dock/types";
import type { ChannelLike, Visibility3D, WorkspaceLayout, WorkspaceLayoutV2 } from "../panels/registry";
import type { StringKey } from "../i18n";
import type { IconName } from "../ui/Icon";
import { isPro, proIds, proProjects } from "../pro/catalog.ts";

export const originalIds = ["aeb","regen","force","can","omni","steering","motorcycle"] as const;
export const demoIds = [...originalIds,"lidar","fusion",...proIds] as const;
export type DemoId = typeof demoIds[number];

export function demoId(url: string): DemoId | undefined {
  return demoIds.find(id => url === "/samples/" + id);
}

export const instrumentLabels = {
  demoCockpit: "demo.cockpit",
  demoWheels: "demo.wheels",
  demoTracking: "demo.tracking",
  demoAssist: "demo.assist",
  demoBattery: "demo.battery",
  demoCells: "demo.cells",
  demoMotor: "demo.motor",
  demoGauges: "demo.gauges",
  demoArm: "demo.arm",
  demoChassis: "demo.chassis",
  demoImu: "demo.imu",
  demoWrench: "demo.wrench",
  demoBus: "demo.bus",
  demoDbc: "demo.dbc",
  demoJointCurve: "demo.jointCurve",
  demoPath: "demo.path",
  demoVelocity: "demo.velocity",
  demoPower: "demo.power",
  demoDecoded: "demo.decoded",
} as const satisfies Record<string, StringKey>;
export type Instrument = keyof typeof instrumentLabels;

// The kind identifies the matching renderer and signal in the simulation.
export const instruments = [
  { type: "demoCockpit", kind: 0, icon: "gauge", topic: "/vehicle/state" },
  { type: "demoWheels", kind: 1, icon: "sliders", topic: "/vehicle/wheels" },
  { type: "demoTracking", kind: 2, icon: "line-chart", topic: "/vehicle/control" },
  { type: "demoAssist", kind: 3, icon: "activity", topic: "/vehicle/adas" },
  { type: "demoBattery", kind: 4, icon: "gauge", topic: "/battery_state" },
  { type: "demoCells", kind: 5, icon: "table", topic: "/battery_state" },
  { type: "demoMotor", kind: 6, icon: "activity", topic: "/vehicle/motor" },
  { type: "demoGauges", kind: 7, icon: "gauge", topic: "/vehicle/state" },
  { type: "demoArm", kind: 8, icon: "frames", topic: "/joint_states" },
  { type: "demoChassis", kind: 9, icon: "route", topic: "/robot/odom" },
  { type: "demoImu", kind: 10, icon: "compass", topic: "/imu/data" },
  { type: "demoWrench", kind: 11, icon: "activity", topic: "/robot/wrench" },
  { type: "demoBus", kind: 12, icon: "link", topic: "/can/rx" },
  { type: "demoDbc", kind: 13, icon: "braces", topic: "/can/rx" },
  { type: "demoJointCurve", kind: 14, icon: "line-chart", topic: "/joint_states" },
  { type: "demoPath", kind: 15, icon: "route", topic: "/robot/odom" },
  { type: "demoVelocity", kind: 16, icon: "line-chart", topic: "/robot/odom" },
  { type: "demoPower", kind: 17, icon: "line-chart", topic: "/battery_state" },
  { type: "demoDecoded", kind: 18, icon: "activity", topic: "/can/rx" },
] as const satisfies readonly {type: Instrument; kind: number; icon: IconName; topic: string}[];

type Tree = MosaicNode<string>;
type Plan = {title: StringKey; tree: Tree; plot?: readonly string[]};
type Project = {
  initial: number;
  moments: readonly (readonly [number, StringKey])[];
  layouts: readonly [Plan, Plan];
};
function split(direction: "row" | "column", a: Tree, b: Tree, percent: number): Tree {
  return {type: "split", direction, children: [a, b], splitPercentages: [percent, 100 - percent]};
}

const row = (a: Tree, b: Tree, percent: number) => split("row", a, b, percent);
const column = (a: Tree, b: Tree, percent: number) => split("column", a, b, percent);

const streetMoments = [[3, "demo.lidarEvent0"], [14, "demo.lidarEvent1"], [24, "demo.lidarEvent2"]] as const;
export const demos: Record<DemoId, Project> = {
  ...proProjects,
  lidar: {
    initial: 0,
    moments: streetMoments,
    layouts: [
      {title: "demo.lidarLayout0", tree: "scene3d"},
      {title: "demo.lidarLayout1", tree: column("scene3d", "plot", 73), plot: ["speed_mps"]},
    ],
  },
  fusion: {
    initial: 0,
    moments: streetMoments,
    layouts: [
      {title:"demo.fusionLayout0",tree:row("scene3d",column("wall","plot",74),44),plot:["speed_mps"]},
      {title:"demo.fusionLayout1",tree:row("scene3d",column("image","plot",70),38),plot:["speed_mps"]},
    ],
  },
  aeb: {
    initial: 1,
    moments: [[12.48, "demo.aebEvent0"], [19.6, "demo.aebEvent1"], [24, "demo.aebEvent2"]],
    layouts: [
      {title: "demo.aebLayout0", tree: row("scene3d", column(row("demoCockpit", "demoWheels", 56), row("demoTracking", "demoAssist", 56), 56), 42)},
      {title: "demo.aebLayout1", tree: row("scene3d", column(row("demoCockpit", "demoAssist", 56), "demoTracking", 56), 35)},
    ],
  },
  regen: {
    initial: 1,
    moments: [[13.6, "demo.regenEvent0"], [19.8, "demo.regenEvent1"], [22.6, "demo.regenEvent2"]],
    layouts: [
      {title: "demo.regenLayout0", tree: row("scene3d", column(row("demoBattery", "demoCells", 52), row("demoMotor", "demoPower", 52), 57), 42)},
      {title: "demo.regenLayout1", tree: row("scene3d", row("demoCells", column("demoBattery", "demoPower", 57), 58), 35)},
    ],
  },
  force: {
    initial: 1,
    moments: [[5, "demo.forceEvent0"], [12.48, "demo.forceEvent1"], [18.32, "demo.forceEvent2"]],
    layouts: [
      {title: "demo.forceLayout0", tree: row("scene3d", column(row("demoArm", "demoWrench", 61), "demoJointCurve", 59), 42)},
      {title: "demo.forceLayout1", tree: row("scene3d", row("demoArm", column("demoJointCurve", "demoWrench", 54), 59), 35)},
    ],
  },
  can: {
    initial: 0,
    moments: [[12.48, "demo.canEvent0"], [19.6, "demo.canEvent1"], [20.2, "demo.canEvent2"]],
    layouts: [
      {title: "demo.canLayout0", tree: row("scene3d", column(row("demoBus", "demoDbc", 52), row("demoDecoded", "demoGauges", 52), 54), 42)},
      {title: "demo.canLayout1", tree: row("scene3d", column(row("demoBus", "demoDbc", 53), "demoDecoded", 54), 35)},
    ],
  },
  omni: {
    initial: 0,
    moments: [[4.28, "demo.omniEvent0"], [11, "demo.omniEvent1"], [18.7, "demo.omniEvent2"]],
    layouts: [
      {title: "demo.omniLayout0", tree: row("scene3d", column(row("demoChassis", "demoPath", 49), row("demoImu", "demoVelocity", 49), 56), 42)},
      {title: "demo.omniLayout1", tree: row("scene3d", row("demoPath", column("demoImu", "demoVelocity", 51), 54), 35)},
    ],
  },
  motorcycle: {
    initial: 1,
    moments: [[6.38, "demo.steeringEvent0"], [11.95, "demo.steeringEvent1"], [19.6, "demo.bikeBrake"]],
    layouts: [
      {title: "demo.bikeRide", tree: row("scene3d", column("demoCockpit", "demoWheels", 48), 57)},
      {title: "demo.bikeLean", tree: column(row("scene3d", "demoWheels", 62), "plot", 67), plot: ["lean_deg", "steering_deg"]},
    ],
  },
  steering: {
    initial: 1,
    moments: [[6.38, "demo.steeringEvent0"], [11.95, "demo.steeringEvent1"], [15.92, "demo.steeringEvent2"]],
    layouts: [
      {title: "demo.steeringLayout0", tree: row("scene3d", column(row("demoCockpit", "demoWheels", 56), "demoTracking", 56), 42)},
      {title: "demo.steeringLayout1", tree: row("scene3d", row("demoWheels", column("demoCockpit", "demoTracking", 56), 44), 35)},
    ],
  },
};

export function demoEntry(project: DemoId, index: number) {
  return "demo:" + project + ":" + index;
}

export function initialSeconds(id: DemoId, param: string | null): number {
  const requested = Number(param);
  const { moments, initial } = demos[id];
  return param?.trim() && Number.isFinite(requested) && requested >= 0 && requested <= 30
    ? requested : moments[initial][0];
}

function leaves(tree: Tree): string[] {
  if (typeof tree === "string") return [tree];
  return tree.type === "tabs" ? tree.tabs : tree.children.flatMap(leaves);
}

export function supportsInstrument(project: DemoId | undefined, type: string) {
  return !!project && Object.hasOwn(instrumentLabels,type) && demos[project].layouts.some(plan => leaves(plan.tree).includes(type));
}

const sideMinWidth = 480;
const sideMaxHeight = 520;
export const demoSideQuery = `(min-width: ${sideMinWidth}px) and (max-height: ${sideMaxHeight}px)`;

export function demoArrangement(width: number, height: number): boolean | "side" {
  if (width >= sideMinWidth && height <= sideMaxHeight) return "side";
  return width < 700;
}

export function demoInner(id: DemoId, index: number, channels: ChannelLike[], compact: boolean | "side" = false): WorkspaceLayout {
  const plan = demos[id].layouts[index];
  const windows: WorkspaceLayout["windows"] = {};
  const order = leaves(plan.tree);
  for (const type of order) {
    if (type === "plot" && plan.plot) {
      const state = channels.find(c => c.topic === "/" + id + "/state");
      const series = state ? plan.plot.map(path => ({channelId: state.id, path, filter: ""})) : [];
      windows[type] = {id: type, type, bindId: state?.id ?? null, settings: {series}};
      continue;
    }
    if (id==="fusion" && type==="wall") {
      windows.wall = {id:type,type,bindId:null,settings:{fit:"contain",wallPlan:{
        auto:true, rows:[], grid:"2x2", projection:{enabled:true,scene:"/perception/objects"},
      }}};
      continue;
    }
    if (id==="fusion" && type==="image") {
      windows.image = {id:type,type,bindId:channels.find(c=>c.topic==="/cameras/front/image")?.id ?? null,
        settings:{overlayScene:channels.find(c=>c.topic==="/perception/objects")?.id}};
      continue;
    }
    if (type==="scene3d"||type==="joints") {
      if (type==="scene3d" && (id==="lidar" || id==="fusion")) {
        const points = channels.find(c=>c.topic==="/lidar/points")?.id;
        const objects = id==="fusion" ? channels.find(c=>c.topic==="/perception/objects")?.id : undefined;
        const sceneChannels = [objects,points].filter((c):c is number=>c!=null);
        const bindId = sceneChannels[0] ?? null;
        const cloud = index === 0 || id==="fusion"
          ? {mode:"field", field:"intensity", palette:"icefire", min:0, max:255, size:2}
          : {mode:"field", field:"z", palette:"turbo", min:-1, max:9, size:2};
        windows[type] = {id:type,type,bindId,settings:{
          sceneChannels, visibility:{car:false},
          ...(id==="fusion" && {robotFixedFrame:"base_link"}),
          sceneStyle:{preset:"wireframe",cloud},
          initialView:{yaw:-2.82,pitch:.45,dist:22,target:[9,1.45,1.3]},
        }};
        continue;
      }
      const suffix=type==="joints"?"/joint_states":"/state";
      const bindId=channels.find(c=>c.topic==="/"+id+suffix)?.id??null;
      windows[type]={id:type,type,bindId,settings:type==="scene3d"
        ?{sceneChannels:bindId==null?[]:[bindId],visibility:{car:false}} : {}};
      continue;
    }
    if (isPro(type)||type==="map") {
      const ais=type==="map" && id==="harbor-ais";
      windows[type] = {id:type,type,bindId:channels.find(c => c.topic === "/"+id+"/state")?.id ?? null,
        ...(ais?{settings:{mapMission:false}}:{})};
      continue;
    }
    const instrument = instruments.find(p => p.type === type)!;
    const bindId = channels.find(channel => channel.topic === instrument.topic)?.id ?? null;
    const settings = id !== "motorcycle" ? undefined
      : type === "demoWheels" ? {vehicleModel:"motorcycle"}
      : type === "demoCockpit" ? {speedometer:"digital",steeringControl:"handlebar"} : undefined;
    windows[type] = { id: type, type: instrument.type, bindId, ...(settings && {settings}) };
  }
  // Both compact modes keep the scene mounted as instruments change. In short
  // windows two rows leave no canvas once the fixed transport and toolbars fit.
  if (!compact || order.length===1) return {version: 1, windows, tree:plan.tree};
  const tabs: Tree = {type:"tabs",tabs:order.slice(1),activeTabIndex:0};
  const tree = compact === "side" ? row(order[0], tabs, 56) : column(order[0], tabs, 60);
  return {version: 1, windows, tree};
}

/** Only upgrade the old generated preset. A visibility edit saves the full
 * set of flags and a personal copy, both of which must keep the user's choice. */
export function migrateDemoGrid(project: DemoId, channels: ChannelLike[], saved: WorkspaceLayoutV2): WorkspaceLayoutV2 {
  const scene = saved.inner.windows.scene3d;
  const visibility = scene?.settings?.visibility as Partial<Visibility3D> | undefined;
  if (visibility?.grid !== false || visibility.car !== false || Object.keys(visibility).length !== 2) return saved;
  const index = demos[project].layouts.findIndex((_, i) => saved.layoutEntry === demoEntry(project, i));
  if (index < 0 || saved.desk || Object.keys(saved.extraWorkspaces ?? {}).length) return saved;

  const upgraded = {...scene, settings: {...scene.settings, visibility: {car:false}}};
  const windows = {...saved.inner.windows, scene3d: upgraded};
  if (JSON.stringify(windows) !== JSON.stringify(demoInner(project, index, channels).windows)) return saved;
  return {...saved, inner: {...saved.inner, windows}};
}

export function copyName(title: string, existing: string[]): string {
  const names = new Set(existing);
  let name = title;
  for (let i = 1; names.has(name); i++) name = title + " " + i;
  return name;
}
