import { isRobotDescription, isRobotSource, robotMatch } from "../robot/robotSignals";
import type { MosaicNode } from "../dock/types";
import { insertBesideShare } from "../dock/tree";
import { gpsCandidates, gpsFields } from "../map/gps";
import { isIndexedPath, pathScore, seedSeries, type SeedSeries } from "../plotSeed";
import { isRosSceneChannel } from "../ros/scene";
import {
  channelCandidates, collectIds, defaultOuter, focusSingleton, isDeviceScene, isImageChannel, isSceneChannel, isTfChannel,
  nextPanelId, SINGLETON_TF, SINGLETON_TIMELINE, SINGLETON_WORKSPACE, type ChannelLike, type PanelInstance,
  type PanelType, type WorkspaceLayout, type WorkspaceLayoutV2,
} from "../panels/registry";
import { cameraCatalog } from "../panels/wallPlan";
import { scope } from "../pro/signals";

export const ROBOT_PROJECTS = ["amr", "arm", "grasp", "humanoid"] as const;
export const PROJECTS = ["parking", "perception", "gps", "ros", ...ROBOT_PROJECTS, "px4", "remote"] as const;
export type Project = typeof PROJECTS[number];
export interface Match {
  id: Project;
  matched: number;
  total: number;
  missing: PanelType[];
  /** The TF view and secondary map source are not separate inner panels. */
  missingTf?: boolean;
  missingSecond?: boolean;
  score: number;
  preview: WorkspaceLayout;
}

// The gallery and applied workspace consume the same bindings. Only the latter allocates IDs.
interface Slot extends Omit<PanelInstance, "id"> { matched: boolean }
interface Plan extends Pick<Match, "missingTf" | "missingSecond"> { slots: Slot[]; bonus: number }

function panel(type: PanelType, channel?: ChannelLike, settings?: PanelInstance["settings"]): Slot {
  return { type, bindId: channel?.id ?? null, settings, matched: !!channel };
}

function scene(layers: ChannelLike[]): Slot {
  return panel("scene3d", layers[0], { sceneChannels: layers.map(c => c.id) });
}

// Older public drive packages predate the steering instrument. Adapt their
// initial workbench in memory, leaving user layouts and package bytes intact.
function steeringSlot(channels: ChannelLike[]): Slot[] {
  const found = channels.filter(c => c.paths?.includes("steering_deg") &&
    (/(^|\/)vehicle\/(?:state|motion)$/.test(c.topic) || c.schemaName==="traxis.demo.StreetState"));
  return found.length === 1 ? [panel("demoCockpit", found[0], { steeringFocus:true, singleTopic:true })] : [];
}

export function driveInstruments(inner: WorkspaceLayout, channels: ChannelLike[], compact=false): WorkspaceLayout {
  const windows = Object.values(inner.windows);
  const plot = windows.find(w => w.type === "plot");
  const [wheel] = steeringSlot(channels);
  if (!plot || !wheel || windows.some(w => w.type === "demoCockpit")) return inner;
  const id = nextPanelId(wheel.type, Object.keys(inner.windows));
  const main = compact && windows.find(w=>w.type==="scene3d");
  const tree = main ? split("column", [main.id,{type:"tabs",activeTabIndex:0,
    tabs:[id,...windows.filter(w=>w!==main).map(w=>w.id)]}],55,45) :
    insertBesideShare(inner.tree, plot.id, id, "right", .39);
  if (!tree || tree === inner.tree) return inner;
  const { type, bindId, settings } = wheel;
  return { ...inner, tree, windows: { ...inner.windows, [id]: { id, type, bindId, settings } } };
}

function message(c?: ChannelLike): Slot {
  return panel("raw", c, { view: c?.encoding === "json" ? "text" : "hex" });
}

function plot(fields: SeedSeries[]): Slot {
  const series = fields.map(field => ({ ...field, filter: "" }));
  return { type: "plot", matched: series.length > 0, bindId: null, settings: { series } };
}

// Only declared fields, never Plot's fallback to message size or a guessed field path.
function fields(channels: ChannelLike[], pattern: RegExp, limit = 1, indexed = false): SeedSeries[] {
  for (const c of channels) {
    const paths = c.paths?.filter(p => pattern.test(p) && (indexed || !isIndexedPath(p)));
    if (paths?.length) return paths.slice(0, limit).map(path => ({ channelId: c.id, path }));
  }
  return [];
}

function trend(channels: ChannelLike[]): Slot {
  const scalar = channels.map(c => ({ ...c, paths: c.paths?.filter(p =>
    !isIndexedPath(p) && pathScore(p) >= 0 && !/^__|(^|\.)(timestamp|time|timestamp_ns)$/i.test(p)) }))
    .filter(c => c.paths?.length);
  const first = seedSeries(scalar);
  return plot(first ? [first] : []);
}

function plans(channels: ChannelLike[], tracks: number[]): Record<Project, Plan> {
  const cameras = cameraCatalog(tracks, channels, isImageChannel).sources.some(s => s.detected);
  const tf = channels.find(isTfChannel);
  const data = channels.filter(c => !["video", "image", "audio"].includes(c.kind ?? "") &&
    !isImageChannel(c) && !isTfChannel(c));
  const layers = data.filter(c => isSceneChannel(c) && (isRosSceneChannel(c) || c.kind === "pointcloud" ||
    /pointcloud|sceneupdate/i.test(c.schemaName ?? "") || c.recommendedPanel === "scene3d" ||
    (!c.recommendedPanel && /(^|\/)(scene|objects?|obstacles?|lane_lines|markers?|trajectory|path|bounding_boxes)$/i.test(c.topic))));
  const geometry = new Set(layers);
  // Generated devices also carry GPS, speed and telemetry in the scene message.
  const signals = data.filter(c => !geometry.has(c) || isDeviceScene(c));
  const aircraft: ChannelLike[] = [], ground: ChannelLike[] = [];
  for (const c of signals) {
    const flight = /(^|[/. ])(fmu|px4|uorb)([/_ .]|$)/i.test(c.topic + " " + c.schemaName) ||
      /^traxis\.pro\.(quad-flight|fixed-wing)$/.test(c.schemaName ?? "");
    (flight ? aircraft : ground).push(c);
  }
  // Never combine one aircraft's flight deck with a second aircraft's sticks.
  const px4 = new Set(aircraft.map(scope)).size===1 ? aircraft : [];
  const vehicle = ground.filter(c => /(^|[/_.])(vehicle|car|ego|chassis|can|drive|speed|state|odom)([/_.]|$)/i.test(c.topic) ||
    c.paths?.some(p => /(^|\.)(vehicle|ego)_?speed/i.test(p)));
  const speed = fields(vehicle, /(^|\.)(?:(?:vehicle|ego)_?)?speed(_?(kph|mps|kmh|m_s))?$/i);
  const steering = steeringSlot(ground);
  const parkingScene = layers.find(c => /objects?|obstacles?/i.test(c.topic)) ??
    layers.find(c => /sceneupdate/i.test(c.schemaName ?? ""));
  const cloud = layers.find(c => c.kind === "pointcloud" || /pointcloud/i.test(c.schemaName ?? ""));
  const objects = [parkingScene, cloud].filter((c): c is ChannelLike => !!c);
  const stats = ground.filter(c => /perception|detection|tracking/i.test(c.topic));
  const stateChannels = channelCandidates("states", [...stats, ...vehicle, ...ground.filter(c => c.recommendedPanel === "states")]);
  const state = fields(stateChannels, /(^|\.)(state|mode|gear|drive_mode|operating_state|status)$/i)[0];
  const diagnostics = channelCandidates("diagnostics", ground);
  const diagnostic = diagnostics.find(c => /DiagnosticArray|diagnostics/.test(c.schemaName + " " + c.topic)) ?? diagnostics[0];

  const fixes = gpsCandidates(signals).filter(c => gpsFields(c).lat);
  const [fix, second] = fixes;
  const position = [fix, second].find(c => c?.encoding === "json");
  const errors = fields(ground.filter(c => /gps|gnss|localization|position|rtk/i.test(c.topic)),
    /(^|\.)(pos(?:ition)?_std_[xyz]|(?:position|cross_track|horizontal|vertical)_error(?:_m)?)$/i, 3);
  const accuracy = fields(fixes, /(^|\.)(hacc|(?:horizontal_?)?accuracy(_?m)?|eph)$/i);

  const ros = layers.filter(c => isRosSceneChannel(c) || /sensor_msgs\/.*PointCloud/i.test(c.schemaName ?? ""));
  const scan = ros.find(c => /LaserScan/i.test(c.schemaName ?? ""));
  const path = ros.find(c => /\/Path$/i.test(c.schemaName ?? ""));
  const robot = [scan, path].filter((c): c is ChannelLike => !!c);
  const rosMessage = ground.find(c => /^(nav_msgs|geometry_msgs|sensor_msgs)\//i.test(c.schemaName ?? "") &&
    !fixes.includes(c)) ?? scan ?? ros[0] ?? tf;

  const joints = robotMatch("joints", channels);
  const source = joints ?? channels.find(isRobotSource);
  const tool = robotMatch("endpose", channels);
  const fk = !!joints && channels.some(isRobotDescription);
  const motion = (type: "endpose" | "toolpath") => ({
    ...panel(type,tool), matched: !!tool || fk,
  });
  const hand = robotMatch("gripper", channels);
  const forces = robotMatch("wrench", channels);
  const balance = robotMatch("robotstate", channels);
  const episode = robotMatch("episode", channels);
  const sidePose = (side: string) => robotMatch("endpose", channels.filter(c =>
    c.topic.trim().toLowerCase().split(/[/_]/).includes(side)));
  const left = sidePose("left"), right = sidePose("right");
  const map = robotMatch("navigation", channels);
  const odom = robotMatch("pose", channels);
  const chassis = odom && (/\/Odometry$/i.test(odom.schemaName ?? "") || odom.paths?.includes("twist.twist.linear.x")) ? odom : undefined;
  const velocity = fields(channels.filter(c => /(?:^|\/)(?:speed|odom|cmd_vel)$/i.test(c.topic)),
    /(^|\.)(?:speed_mps|angular_rps|linear\.x|angular\.z)$/i, 2);
  const camera = (arrangement = "grid") => ({...panel("wall", undefined, { arrangement }), matched:cameras});
  const world = layers.find(c => /sceneupdate/i.test(c.schemaName ?? "") || /^\/?scene$/i.test(c.topic))
    ?? layers.find(isDeviceScene);
  const renderRobot = (navigation = false) => {
    const visible = (navigation ? [world, scan, path, cloud] : [world, cloud]).filter((c): c is ChannelLike => !!c);
    const targets = visible.length ? [...new Set(visible)] : source ? [source] : ros.slice(0,1);
    return panel("scene3d", targets[0], {
      sceneChannels: targets.map(c => c.id), visibility: {car:false},
      ...(navigation && tf ? {robotFixedFrame:"map"} : {}),
    });
  };

  const attitude = fields(px4, /(^|\.)(roll|pitch|yaw|heading)(_(deg|rad))?$/i, 3);
  const q = fields(px4.filter(c => /attitude/i.test(c.topic + " " + c.schemaName)), /(^|\.)q\.[0-3]$/i, 4, true);
  const attitudeSources = px4.filter(c=> /\/fmu\/out\/vehicle_attitude(?:_v\d+)?$/i.test(c.topic) ||
    /^px4_msgs\/(?:msg\/)?VehicleAttitude$/.test(c.schemaName ?? "") ||
    c.paths?.includes("roll_deg") && c.paths.includes("pitch_deg"));
  const horizon = attitudeSources.length===1 ? attitudeSources[0] : undefined;
  const controls = px4.filter(c=>/\/fmu\/out\/input_rc(?:_v\d+)?$/i.test(c.topic) ||
    /^px4_msgs\/(?:msg\/)?InputRc$/.test(c.schemaName ?? "") || c.paths?.some(p=>/^rc(_raw)?(\.|$)/.test(p)));
  const flight = fields(px4, /(^|\.)(nav_state|arming_state|flight_mode|altitude|alt|alt_msl|altitude_m)$/i)[0];
  const telemetry = px4.find(c => /telemetry|vehicle_?status/i.test(c.topic + " " + c.schemaName)) ?? px4[0];
  const log = ground.find(c => c.recommendedPanel === "log" || /(^|\/)(logs?|rosout|events?)$/i.test(c.topic)
    || /(^|[/.])Log$/i.test(c.schemaName ?? ""));
  const metrics = ground.filter(c => c !== log && c.recommendedPanel !== "log" &&
    /(^|\/)(metrics|health|system|cpu|memory|network|telemetry)(\/|$)/i.test(c.topic));

  return {
    parking: {
      slots: [
        { ...panel("wall", undefined, { arrangement: "grid" }), matched: cameras },
        scene(parkingScene ? [parkingScene] : layers.slice(0, 1)), plot(speed), ...steering,
      ],
      bonus: cameras ? 40 : 0,
    },
    perception: {
      slots: [
        scene(objects.length ? [...new Set(objects)] : layers.slice(0, 1)),
        panel("states", stateChannels.find(c => c.id === state?.channelId), { pa: state?.path }),
        stats.length ? trend(stats) : plot(speed),
        panel("diagnostics", diagnostic), ...steering,
      ],
      bonus: cloud || parkingScene ? 20 : 0,
    },
    gps: {
      slots: [
        panel("map", fix, { unbound: !fix, mapPrimary: { topic: fix?.topic },
          mapExtra: second ? [{ channel: second.id, topic: second.topic }] : [] }),
        plot(errors.length ? errors : accuracy), position ? panel("table", position) : message(fix), ...steering,
      ],
      missingSecond: !second, bonus: second ? 20 : fix ? 10 : 0,
    },
    ros: {
      slots: [robot.length || ros.length ? scene(robot.length ? robot : ros.slice(0, 1)) : renderRobot(), message(rosMessage)],
      missingTf: !tf, bonus: tf && ros.length ? 25 : 0,
    },
    amr: {
      slots: [renderRobot(true), panel("navigation", map), plot(velocity), message(odom), camera(),
        panel("demoChassis", chassis, {singleTopic:true, unbound:!chassis})],
      missingTf: !tf, bonus: map && odom && (path || scan) ? (robotMatch("plan", channels) || channels.some(c => /\/robot\/speed$/i.test(c.topic)) ? 55 : 30) : 0,
    },
    arm: {
      slots: [renderRobot(), panel("joints", joints, {jointDiagram:"arm"}), motion("endpose"), panel("jointplot", joints),
        motion("toolpath"), panel("wrench", forces)],
      bonus: joints && (tool || robotMatch("jointCommand", channels) || fk) ? 45 : 0,
    },
    grasp: {
      slots: [renderRobot(), camera("primary"), motion("toolpath"), panel("gripper", hand),
        panel("wrench", forces), panel("episode", episode), panel("joints", joints, {jointDiagram:"arm"})],
      bonus: cameras && (episode || hand) && joints ? 75 : 0,
    },
    humanoid: {
      slots: [renderRobot(), panel("joints", joints, {jointDiagram:"body"}), panel("robotstate", balance),
        panel("toolpath", left), panel("toolpath", right), camera(), panel("jointplot", joints)],
      bonus: joints && balance && /\/(?:balance|foot_pressure)$/i.test(balance.topic)
        && [balance, left, right].every(c => c && c.topic.startsWith(joints.topic.slice(0,joints.topic.lastIndexOf("/")+1))) ? 80 : 0,
    },
    px4: {
      slots: [panel("gauge", px4.find(c => c.id === flight?.channelId), { pa: flight?.path }),
        message(telemetry), plot(attitude.length ? attitude : q),
        panel("proA1",horizon,{singleTopic:true,unbound:!horizon}),
        ...(controls.length===1 ? [panel("proC3",controls[0],{singleTopic:true})] : [])],
      bonus: px4.length ? 40 : 0,
    },
    remote: {
      slots: [trend(metrics), panel("log", log), panel("table", metrics.find(c => c.encoding === "json"))],
      bonus: metrics.length ? 10 : 0,
    },
  };
}

export function matchProjects(channels: ChannelLike[], tracks: number[]): Match[] {
  const options = plans(channels, tracks);
  return PROJECTS.map(id => {
    const { slots, bonus, ...extra } = options[id];
    const missing = slots.filter(slot => !slot.matched).map(slot => slot.type);
    const supplemental = Object.values(extra);
    const total = slots.length + supplemental.length;
    const matched = total - missing.length - supplemental.filter(Boolean).length;
    // Rank by coverage plus project-specific evidence, without inflating the displayed counts.
    return { id, matched, total, missing, ...extra, preview: buildProject(id, slots),
      score: id==="humanoid" && !bonus ? 0 : 100 * matched / total + bonus };
  }).sort((a, b) => b.score - a.score);
}

type Tree = MosaicNode<string>;
function split(direction: "row" | "column", children: Tree[], ...splitPercentages: number[]): Tree {
  return { type: "split", direction, children, splitPercentages };
}

// An imported layout can retain a zero-width split even after its workspace tab is activated.
function revealWorkspace(tree: Tree): Tree {
  if (typeof tree === "string" || tree.type === "tabs") return focusSingleton(tree, SINGLETON_WORKSPACE);
  const index = tree.children.findIndex(child => collectIds(child).has(SINGLETON_WORKSPACE));
  if (index < 0) return tree;
  const children = [...tree.children];
  children[index] = revealWorkspace(children[index]);
  const weights = tree.splitPercentages;
  return { ...tree, children, splitPercentages: weights && weights[index] <= 0 ? undefined : weights };
}

export function projectLayout(id: Project, channels: ChannelLike[], tracks: number[], taken: string[] = []): WorkspaceLayout {
  return buildProject(id, plans(channels, tracks)[id].slots, taken);
}

// Previews use the same plan and ratios without allocating live panel IDs or storing bindings.
function buildProject(id: Project, slots: Slot[], taken?: string[]): WorkspaceLayout {
  const windows: WorkspaceLayout["windows"] = {};
  const tabs = (...ids: string[]): Tree => ({type:"tabs", tabs:ids, activeTabIndex:0});
  const [a, b, c, d, e, f, g] = slots.map(({ type, bindId, settings }, index) => {
    const key = taken ? nextPanelId(type, taken) : "preview-"+index;
    windows[key] = taken ? { id: key, type, bindId, settings } :
      { id: key, type, bindId: null, settings:settings?.steeringFocus ? {steeringFocus:true} : undefined };
    return key;
  });
  let tree: Tree;
  switch (id) {
    case "parking": tree = split("row", [a, split("column", [b, d ? split("row", [c,d], 60,40) : c], 65,35)], 48, 52); break;
    case "perception": tree = split("row", [a, split("column", [e ? split("row", [b,e],55,45) : b, c, d], 34, 34, 32)], e?55:65, e?45:35); break;
    case "gps": tree = split("row", [a, split("column", [d ? split("row", [b,d],58,42) : b, c], 55, 45)], d?53:64,d?47:36); break;
    case "ros": tree = split("row", [a, b], 68, 32); break;
    case "amr": tree = split("row", [split("column", [a,split("row",[c,f],50,50)], 61,39), split("column", [b,tabs(e,d)], 65,35)], 60,40); break;
    case "arm": tree = split("row", [split("column", [a,d], 60,40), split("column", [b,tabs(c,e,f)], 52,48)], 61,39); break;
    case "grasp": tree = split("column", [split("row", [a,b], 46,54), split("row", [g,c,tabs(d,e),f], 31,24,22,23)], 57,43); break;
    case "humanoid": tree = split("row", [split("column", [a,split("row", [d,e],50,50)], 55,45),
      split("column", [tabs(b,g),tabs(c,f)], 55,45)], 57,43); break;
    case "px4": tree = split("row", [split("column",[d,c],60,40),
      e ? split("column",[e,split("row",[a,b],42,58)],60,40) : split("column",[a,b],45,55)], 59,41); break;
    case "remote": tree = split("column", [a, split("row", [b, c], 60, 40)], 52, 48); break;
  }
  return { version: 1, windows, tree };
}

export function withProjectLayout(id: Project, channels: ChannelLike[], tracks: number[], layout: WorkspaceLayoutV2): WorkspaceLayoutV2 {
  const inner = projectLayout(id, channels, tracks, Object.keys(layout.inner.windows));
  const compact = typeof window !== "undefined" && window.innerWidth < 700;
  if (compact) {
    const ids = Object.keys(inner.windows);
    const primary = id === "px4" ? ids.findIndex(key=>inner.windows[key].type==="proA1") : 0;
    const main = ids.splice(primary,1)[0];
    const focus = ids.findIndex(key => ["demoCockpit","demoChassis","joints","proC3"].includes(inner.windows[key].type));
    const tools: Tree = ids.length === 1 ? ids[0] : { type: "tabs", tabs: ids, activeTabIndex: Math.max(0,focus) };
    const diagram = focus >= 0 && inner.windows[ids[focus]].type==="joints";
    inner.tree = split("column", [main, tools], diagram?48:58, diagram?52:42);
  }
  const defaults = defaultOuter().outerWindows;
  const outerWindows = { ...layout.outerWindows };
  outerWindows[SINGLETON_WORKSPACE] ??= defaults[SINGLETON_WORKSPACE];
  const ids = collectIds(layout.outerTree);
  let outerTree = layout.outerTree;
  if (!ids.has(SINGLETON_WORKSPACE)) {
    outerTree = ids.has(SINGLETON_TIMELINE)
      ? insertBesideShare(outerTree, SINGLETON_TIMELINE, SINGLETON_WORKSPACE, "top", 0.85)!
      : split("row", [SINGLETON_WORKSPACE, outerTree], 75, 25);
  }
  // TF is a workspace view. Dock it by the canvas, leaving the transport and custom docks intact.
  if (id === "ros" || (id === "amr" && !compact)) {
    outerWindows[SINGLETON_TF] ??= defaults[SINGLETON_TF];
    outerTree = ids.has(SINGLETON_TF)
      ? focusSingleton(outerTree, SINGLETON_TF)
      : insertBesideShare(outerTree, SINGLETON_WORKSPACE, SINGLETON_TF, compact ? "bottom" : "right", id === "amr" ? 0.18 : 0.25)!;
  }
  outerTree = revealWorkspace(outerTree);
  return { ...layout, outerWindows, outerTree, inner };
}
