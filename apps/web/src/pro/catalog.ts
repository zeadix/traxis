import type { IconName } from "../ui/Icon";
import type { StringKey } from "../i18n";
import type { MosaicNode } from "../dock/types";
import type { PanelInstance, WorkspaceLayout } from "../panels/registry";

export const proLabels = {
  proR1: "pro.R1",
  proR2: "pro.R2",
  proR3: "pro.R3",
  proR4: "pro.R4",
  proR5: "pro.R5",
  proR6: "pro.R6",
  proR7: "pro.R7",
  proR8: "pro.R8",
  proC1: "pro.C1",
  proC2: "pro.C2",
  proC3: "pro.C3",
  proC4: "pro.C4",
  proA1: "pro.A1",
  proA2: "pro.A2",
  proA3: "pro.A3",
  proA4: "pro.A4",
  proM1: "pro.M1",
  proM2: "pro.M2",
  proM3: "pro.M3",
  proM4: "pro.M4",
  proM5: "pro.M5",
} as const satisfies Record<string,StringKey>;
export type ProType = keyof typeof proLabels;
export const isPro = (k: string): k is ProType => Object.hasOwn(proLabels, k);
export const proLibrary = [
  { type:"proR1", icon:"target" },
  { type:"proR2", icon:"arrows-up-down" },
  { type:"proR3", icon:"route" },
  { type:"proR4", icon:"compass" },
  { type:"proR5", icon:"sliders" },
  { type:"proR6", icon:"frames" },
  { type:"proR7", icon:"activity" },
  { type:"proR8", icon:"route" },
  { type:"proC1", icon:"layers" },
  { type:"proC2", icon:"sliders" },
  { type:"proC3", icon:"sliders" },
  { type:"proC4", icon:"compass" },
  { type:"proA1", icon:"gauge" },
  { type:"proA2", icon:"route" },
  { type:"proA3", icon:"activity" },
  { type:"proA4", icon:"video" },
  { type:"proM1", icon:"compass" },
  { type:"proM2", icon:"gauge" },
  { type:"proM3", icon:"map" },
  { type:"proM4", icon:"line-chart" },
  { type:"proM5", icon:"waveform" },
] as const satisfies readonly {type:ProType;icon:IconName}[];

export const keywords:Record<string,string> = {
  proR1: "quadruped contact load",
  proR2: "timing phase duty",
  proR3: "trajectory stride",
  proR4: "CoP CoM support",
  proR5: "wheel-leg tracked slip",
  proR6: "bimanual arm",
  proR7: "finger tactile",
  proR8: "base tool pick",
  proC1: "fleet robot",
  proC2: "motor rpm thrust",
  proC3: "radio controller",
  proC4: "wind speed",
  proA1: "PFD PX4 IMU",
  proA2: "flight mission",
  proA3: "GPS EKF MAVLink",
  proA4: "camera gimbal",
  proM1: "NMEA Signal K SOG COG",
  proM2: "rudder USV",
  proM3: "MMSI CPA TCPA",
  proM4: "depth",
  proM5: "sonar echo",
};

type Node = MosaicNode<string>;
const split=(direction:"row"|"column",first:Node,second:Node,n:number):Node =>
  ({type:"split",direction,children:[first,second],splitPercentages:[n,100-n]});

// The first two leaves are also the scene and active instrument on compact
// displays. Keep controls visible without replacing a plot, map or analysis.
function controlGrid(control: ProType, ...keys: [string,string,string,string]): Node {
  return split("row", split("column", "scene3d", control, 56), grid(...keys), 40);
}

function balanceOverview(biped: boolean): Node {
  if (biped) {
    // A standing biped needs the full height so the head clears the scene tools.
    const posture = split("row", "proR1", "proR4", 47);
    const timing = split("column", "proR2", "plot", 50);
    return split("row", "scene3d", split("column", posture, timing, 45), 37);
  }
  const instruments = split("column", "proR1", "proR4", 51);
  return split("column", split("row", "scene3d", instruments, 57), "plot", 71);
}

function spatialGrid(...keys: string[]): Node {
  return split("row", "scene3d", grid(...keys), 42);
}

export function grid(...keys:string[]): Node {
  const [a,b,c,d] = keys.map(id => Object.hasOwn(proLabels,"pro"+id) ? "pro"+id : id);
  if(!b)return a;
  if(!c)return split("row",a,b,52);
  if(!d)return split("row",a,split("column",b,c,51),55);
  return split("column",split("row",a,b,54),split("row",c,d,54),54);
}

function analysisGrid(...keys:string[]):Node {
  // Analysis keeps the spatial reference visible while prioritising readouts.
  return split("row", "scene3d", grid(...keys), 35);
}

export const proProjects = {
  "quadruped": {
    group: "robot", initial: 1,
    moments: [[2, "pro.quadruped2"], [12.08, "pro.quadruped3"], [14, "pro.quadruped4"]],
    layouts: [
      {title: "pro.quadruped0", tree: spatialGrid("R1", "R4", "R2", "C2")},
      {title: "pro.quadruped1", tree: controlGrid("proR1", "R3", "R4", "R2", "joints")},
    ],
  },
  "wheel-leg": {
    group: "robot", initial: 1,
    moments: [[2, "pro.wheelleg2"], [12.08, "pro.wheelleg3"], [14, "pro.wheelleg4"]],
    layouts: [
      {title: "pro.wheelleg0", tree: spatialGrid("R5", "C2", "R1")},
      {title: "pro.wheelleg1", tree: analysisGrid("R5", "R4", "C2", "joints")},
    ],
  },
  "tracked": {
    group: "robot", initial: 1,
    moments: [[2, "pro.tracked2"], [12.08, "pro.tracked3"], [14, "pro.tracked4"]],
    layouts: [
      {title: "pro.tracked0", tree: spatialGrid("R5", "R1", "C2")},
      {title: "pro.tracked1", tree: analysisGrid("R5", "C2", "R4")},
    ],
  },
  "hexapod": {
    group: "robot", initial: 1,
    moments: [[2, "pro.hexapod2"], [12.08, "pro.hexapod3"], [14, "pro.hexapod4"]],
    layouts: [
      {title: "pro.hexapod0", tree: spatialGrid("R1", "R4", "C2")},
      {title: "pro.hexapod1", tree: controlGrid("proR1", "R2", "R3", "R4", "joints")},
    ],
  },
  "bimanual": {
    group: "robot", initial: 1,
    moments: [[4, "pro.bimanual2"], [12, "pro.bimanual3"], [19, "pro.bimanual4"]],
    layouts: [
      {title: "pro.bimanual0", tree: spatialGrid("R6", "R7", "C2")},
      {title: "pro.bimanual1", tree: analysisGrid("R6", "C2", "R7")},
    ],
  },
  "mobile-pick": {
    group: "robot", initial: 1,
    moments: [[4, "pro.mobilepick2"], [12, "pro.mobilepick3"], [19, "pro.mobilepick4"]],
    layouts: [
      {title: "pro.mobilepick0", tree: spatialGrid("R8", "R7", "C2")},
      {title: "pro.mobilepick1", tree: analysisGrid("R8", "C2", "R7")},
    ],
  },
  "quad-load": {
    group: "robot", initial: 1,
    moments: [[5, "pro.load2"], [13, "pro.load3"], [21, "pro.load4"]],
    layouts: [
      {title: "pro.load0", tree: balanceOverview(false), plot: ["left_load_N", "right_load_N"]},
      {title: "pro.load1", tree: analysisGrid("R1", "C2", "joints", "R4")},
    ],
  },
  biped: {
    group: "robot", initial: 1,
    moments: [[6, "pro.biped2"], [12.5, "pro.biped3"], [13.5, "pro.biped4"]],
    layouts: [
      {title: "pro.biped0", tree: balanceOverview(true), plot: ["left_force", "right_force"]},
      {title: "pro.biped1", tree: analysisGrid("R1", "R3", "joints", "C2")},
    ],
  },
  "quad-flight": {
    group: "air", initial: 1,
    moments: [[3, "pro.quadflight2"], [14, "pro.quadflight3"], [24, "pro.quadflight4"]],
    layouts: [
      {title: "pro.quadflight0", tree: controlGrid("proC3", "A1", "A2", "A4", "A3")},
      {title: "pro.quadflight1", tree: controlGrid("proC3", "C2", "A1", "A3", "C4")},
    ],
  },
  "fixed-wing": {
    group: "air", initial: 1,
    moments: [[4, "pro.fixedwing2"], [14, "pro.fixedwing3"], [25, "pro.fixedwing4"]],
    layouts: [
      {title: "pro.fixedwing0", tree: controlGrid("proC3", "A1", "map", "A2", "A3")},
      {title: "pro.fixedwing1", tree: analysisGrid("C3", "A1", "A2", "C4")},
    ],
  },
  "usv": {
    group: "marine", initial: 1,
    moments: [[3, "pro.usv2"], [13, "pro.usv3"], [23, "pro.usv4"]],
    layouts: [
      {title: "pro.usv0", tree: spatialGrid("M2", "M1", "M4", "C4")},
      {title: "pro.usv1", tree: analysisGrid("M2", "C2", "M5", "C3")},
    ],
  },
  "harbor-ais": {
    group: "marine", initial: 1,
    moments: [[5, "pro.harborais2"], [15, "pro.harborais3"], [25, "pro.harborais4"]],
    layouts: [
      {title: "pro.harborais0", tree: controlGrid("proM2", "M3", "map", "M1", "M4")},
      {title: "pro.harborais1", tree: analysisGrid("M2", "M3", "C4", "M5")},
    ],
  },
  "gust-flight": {
    group: "air", initial: 1,
    moments: [[7, "pro.gust2"], [15, "pro.gust3"], [23, "pro.gust4"]],
    layouts: [
      {title: "pro.gust0", tree: controlGrid("proC3", "map", "A1", "plot", "C4"), plot: ["cross_track_m", "wind_mps"]},
      {title: "pro.gust1", tree: analysisGrid("C3", "C2", "A2", "A1")},
    ],
  },
  shoal: {
    group: "marine", initial: 1,
    moments: [[9, "pro.shoal2"], [15, "pro.shoal3"], [24, "pro.shoal4"]],
    layouts: [
      {title: "pro.shoal0", tree: controlGrid("proM2", "M5", "M1", "plot", "M4"), plot: ["depth_m", "groundspeed_mps"]},
      {title: "pro.shoal1", tree: grid("scene3d", "M2", "map", "C2")},
    ],
  },
} as const;
export type ProId = keyof typeof proProjects;
export const proIds = Object.keys(proProjects) as ProId[];
export const isProId = (id:string): id is ProId => Object.hasOwn(proProjects,id);

// Topic namespaces identify scenarios. Schemas identify the physical device shared across scenarios.
const deviceProfiles: Partial<Record<ProId, ProId>> = {
  "quad-load": "quadruped", "gust-flight": "quad-flight", shoal: "usv",
};
export const deviceProfile = (id: ProId) => deviceProfiles[id] ?? id;

export function preset(types:PanelInstance["type"][], device:string, bindId:number|null):WorkspaceLayout {
  const windows:WorkspaceLayout["windows"] = {};
  for(const type of types)windows[type]={type,id:type,bindId,settings:{device}};
  return {version:1,tree:grid(...types),windows};
}
