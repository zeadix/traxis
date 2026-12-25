import type { ChannelLike, PanelInstance } from "../panels/registry";

export const ROBOT_PANELS = [
  "joints", "endpose", "jointplot", "gripper", "wrench", "robotstate", "episode", "navigation", "toolpath",
] as const;
export type RobotType = typeof ROBOT_PANELS[number];
export function isRobotPanel(type: string): type is RobotType {
  return ROBOT_PANELS.some(id => id === type);
}

const topic = (c: ChannelLike) => c.topic.trim().toLowerCase();
const schema = (c: ChannelLike) => c.schemaName?.trim().split("/").pop()?.toLowerCase();
const command = /(?:^|[/_])(targets?|desired|ref(?:erence)?|commands?|cmd|goal)(?:[/_]|$)/;
const jointName = /(?:^|\/)joint_?states?$/;
export function isRobotDescription(c: ChannelLike) {
  return /(?:^|\/)robot_description$/.test(topic(c));
}
export function isJointFeedback(c: ChannelLike) {
  const t = topic(c);
  return !command.test(t) && (schema(c) === "jointstate" || jointName.test(t));
}
export function isRobotSource(c: ChannelLike) {
  return isJointFeedback(c) || isRobotDescription(c);
}

function score(type: string, c: ChannelLike): number {
  const t = topic(c), s = schema(c);
  switch (type) {
    case "joints":
    case "jointplot":
      return isJointFeedback(c) ? (jointName.test(t) ? 4 : 2) : 0;
    case "jointCommand":
      return command.test(t) && (s === "jointstate" || /joint/.test(t)) ? 3 : 0;
    case "endpose":
    case "toolpath":
    case "poseCommand": {
      if (command.test(t) !== (type === "poseCommand")) return 0;
      if (/(?:^|[/_])(tcp|tool|eef|ee|end_effector|grasp|flange)(?:_pose|\/pose|_transform)?$/.test(t)) return 5;
      if (/(?:^|\/)(?:target|goal|actual|desired)_pose$/.test(t)) return 4;
      return s === "posestamped" || s === "pose" ? 1 : 0;
    }
    case "gripper": return /(?:^|\/)(?:gripper|hand)(?:[_/](?:state|status|width|opening|joint_states))?$/.test(t) ? 3 : 0;
    case "wrench": return s === "wrenchstamped" || s === "wrench" || /(?:^|\/)(?:wrench|ft_sensor|force_torque)$/.test(t) ? 3 : 0;
    case "imu": return s === "imu" || /(?:^|\/)imu(?:\/data)?$/.test(t) ? 2 : 0;
    case "robotstate": return /(?:^|\/)(?:balance|contacts?|foot_pressure|robot_state)$/.test(t) ? 4 : score("imu", c);
    case "episode": return /(?:^|\/)(?:episodes?|training|rollout|demonstration)(?:\/step)?$/.test(t) ? 4 : 0;
    case "navigation":
      if (/cost_?map/.test(t)) return 0;
      return /(?:^|\/)(?:map|occupancy_grid)$/.test(t) ? 4 : s === "occupancygrid" ? 2 : 0;
    case "cost": return /(?:^|[/_])cost_?map$/.test(t) ? 3 : 0;
    case "path":
      if (/plan|goal|target/.test(t)) return 0;
      return /(?:^|\/)(?:path|trajectory|track)$/.test(t) ? 3 : s === "path" ? 2 : 0;
    case "plan": return /(?:^|[/_])(?:plan|planned_path|global_path|local_path|target_path)$/.test(t) ? 3 : 0;
    case "pose": return s === "odometry" || /(?:^|\/)(?:odom|robot_pose|amcl_pose|localization\/pose)$/.test(t) ? 3 : 0;
    default: return 0;
  }
}

function available(c: ChannelLike) {
  return !["video","audio","image","pointcloud"].includes(c.kind ?? "") &&
    !/^(?:image|compressedimage|pointcloud2|laserscan|tfmessage)$/.test(schema(c) ?? "");
}

export function robotChannels(type: string, channels: readonly ChannelLike[]): ChannelLike[] {
  return channels.filter(available).sort((a,b) => score(type,b) - score(type,a));
}

export function robotMatch(type: string, channels: readonly ChannelLike[]): ChannelLike | undefined {
  let best: ChannelLike | undefined, high = 0;
  for (const c of channels) {
    if (!available(c)) continue;
    const n = score(type,c);
    if (n > high) { high = n; best = c; }
    else if (n && n === high) best = undefined;
  }
  return best;
}

// Match the same arm and prefer the same robot namespace. Never pair left with right.
export function robotCompanion(type: string, channels: readonly ChannelLike[], primary?: ChannelLike) {
  if (!primary) return robotMatch(type, channels);
  const name = topic(primary);
  const side = /(?:^|[/_])(left|right)(?:[/_]|$)/.exec(name)?.[1];
  const prefix = name.slice(0, name.lastIndexOf("/") + 1);
  const candidates = channels.filter(c => {
    if (primary.id === c.id) return false;
    const arm = /(?:^|[/_])(left|right)(?:[/_]|$)/.exec(topic(c))?.[1];
    return !arm || !side || arm === side;
  });
  const local = candidates.filter(c => {
    const candidate = topic(c);
    return candidate.slice(0,candidate.lastIndexOf("/")+1) === prefix;
  });
  return robotMatch(type, local);
}

const companions: Partial<Record<RobotType, Record<string,string>>> = {
  joints: {commandChannel:"jointCommand"}, jointplot: {commandChannel:"jointCommand"},
  endpose: {commandChannel:"poseCommand",jointChannel:"joints"}, toolpath: {commandChannel:"poseCommand",jointChannel:"joints"},
  robotstate: {imuChannel:"imu"},
  navigation: {poseChannel:"pose", pathChannel:"path", costChannel:"cost", planChannel:"plan"},
};

export function robotBindings(win: PanelInstance, channels: ChannelLike[]): number[] {
  if (!isRobotPanel(win.type) || win.settings?.unbound === true) return [];
  const settings = win.settings ?? {};
  const id = settings.channel ?? win.bindId;
  const primary = id == null ? robotMatch(win.type, channels) : channels.find(c => c.id === id);
  const result = primary ? [primary.id] : [];
  for (const [key, type] of Object.entries(companions[win.type] ?? {})) {
    const chosen = settings[key] ?? robotCompanion(type, channels, primary)?.id;
    if (typeof chosen === "number" && chosen >= 0) result.push(chosen);
  }
  return result;
}
