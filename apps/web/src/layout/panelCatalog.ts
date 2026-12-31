import { STRINGS, t, type StringKey } from "../i18n.ts";
import type { PanelType } from "../panels/registry";
import { keywords } from "../pro/catalog.ts";
import type { IconName } from "../ui/Icon";
import { topicResults } from "../ui/topicSearch.ts";

// Shared panels come first. Source-specific recommendations can only reorder peers.
export const categories = {
  pinned: "ux.bookmark",
  vision: "ux.vision",
  space: "ux.space",
  signal: "ux.signal",
  can: "ux.bus",
  message: "ux.message",
  review: "ux.review",
  extensions: "view.extensions",

  vehicle: "ux.vehicle",
  robot: "ux.robotics",
  air: "ux.air",
  marine: "ux.marine",
  energy: "ux.energy",
  control: "ux.control",
} as const satisfies Record<string, StringKey>;

export const robotSections = {
  motion: "ux.motion",
  manipulation: "ux.manipulation",
  legs: "ux.legs",
  mobility: "ux.mobility",
  training: "ux.training",
} as const satisfies Record<string, StringKey>;

export type Category = keyof typeof categories;
type RobotSection = keyof typeof robotSections;
type Leaf = Exclude<Category, "pinned" | "robot"> | RobotSection;

// Each renderer has exactly one home, whether it came from a project, a device or the base library.
export const locations = {
  video: "vision", wall: "vision", image: "vision",
  scene3d: "space", map: "space", trajectory: "space",
  driveMode:"vehicle", driveFunctions:"vehicle", driveParking:"vehicle", driveTimeline:"vehicle", driveEvents:"vehicle",
  demoCockpit: "vehicle", demoWheels: "vehicle", demoTracking: "vehicle", demoAssist: "vehicle",
  joints: "motion", jointplot: "motion", robotstate: "motion", demoJointCurve: "motion", demoImu: "motion",
  demoArm: "manipulation", endpose: "manipulation", toolpath: "manipulation", gripper: "manipulation",
  wrench: "manipulation", demoWrench: "manipulation", proR6: "manipulation", proR7: "manipulation", proR8: "manipulation",
  proR1: "legs", proR2: "legs", proR3: "legs", proR4: "legs", proR5: "legs",
  demoChassis: "mobility", navigation: "mobility", demoPath: "mobility", demoVelocity: "mobility",
  episode: "training",
  proA1: "air", proA2: "air", proA3: "air", proA4: "air",
  proM1: "marine", proM2: "marine", proM3: "marine", proM4: "marine", proM5: "marine",
  demoBattery: "energy", demoCells: "energy", demoMotor: "energy", demoPower: "energy", proC2: "energy",
  proC3: "control", proC4: "control",
  plot: "signal", signals: "signal", gauge: "signal", states: "signal", audio: "signal", demoGauges: "signal",
  topicGraph: "can", demoBus: "can", demoDbc: "can", demoDecoded: "can",
  raw: "message", table: "message", inspect: "message", query: "message", log: "message",
  diagnostics: "message", health: "message",
  library: "review", version: "review", markdown: "review", proC1: "review",
  extension: "extensions",
} as const satisfies Record<PanelType, Leaf>;

const aliases: Partial<Record<Category | RobotSection, StringKey>> = {
  vehicle: "ux.vehicleAlias", robot: "ux.robotAlias", legs: "ux.legAlias", manipulation: "ux.armAlias",
  mobility: "ux.mobileAlias", air: "ux.airAlias", marine: "ux.marineAlias", can: "ux.busAlias",
};
const panelAliases: Partial<Record<PanelType, StringKey>> = {
  demoCockpit: "demo.steeringWheel",
  proC2: "ux.actuatorAlias", demoImu: "ux.inertialAlias", joints: "ux.jointAlias", jointplot: "ux.jointAlias",
};

export function searchNames(...keys: (StringKey | undefined)[]) {
  return keys.flatMap(key => key ? [STRINGS.zh[key], STRINGS.en[key], t(key)] : []).join(" ");
}

export function catalogEntry(
  { type, icon, topic, alias }: { type: PanelType; icon: IconName; topic?: string; alias?: StringKey },
  title: StringKey,
) {
  const leaf = locations[type];
  const robot = isRobotSection(leaf);
  const section = robot ? leaf : undefined;
  const group = robot ? "robot" : leaf;
  const terms = searchNames(title, categories[group], aliases[group], section && robotSections[section],
    section && aliases[section], alias, panelAliases[type]);
  return { type, icon, title, group, section, keywords: [type, terms, topic, keywords[type], type.startsWith("drive") ? "ADAS APA RPA AVP HAVP NOA ACC AEB Autoware Apollo" : ""].join(" ") } as const;
}

function isRobotSection(leaf: Leaf): leaf is RobotSection {
  return Object.hasOwn(robotSections, leaf);
}

export interface CatalogRow {
  key: string;
  label: string;
  keywords: string;
  group: Category;
  section?: RobotSection;
}

const groupOrder = Object.keys(categories) as Category[];
const sectionOrder = Object.keys(robotSections) as RobotSection[];

export function groupPanels<T extends CatalogRow>(items: T[], pins: string[], query: string) {
  const matches = query.trim()
    ? topicResults(items.map(item => ({ value: item.key, label: item.label, alias: item.keywords, item })), query, true)
      .map(result => result.item)
    : items;
  const grouped = new Map<Category, T[]>();
  for (const item of matches) {
    const key = pins.includes(item.key) ? "pinned" : item.group;
    const rows = grouped.get(key);
    if (rows) rows.push(item);
    else grouped.set(key, [item]);
  }
  return groupOrder.flatMap(key => {
    const rows = grouped.get(key);
    if (!rows) return [];
    const sections = key === "robot" ? sectionOrder.flatMap(id => {
      const children = rows.filter(row => row.section === id);
      return children.length ? [{ id, rows: children }] : [];
    }) : [];
    return [{ key, rows, sections }];
  });
}
