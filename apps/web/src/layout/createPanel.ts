import { idsOf } from "../dock/tree";
import {
  nextPanelId, pickGpsChannel, pickImageChannel, pickRawChannel, pickSceneChannel,
  type ChannelLike, type PanelInstance, type PanelType, type WorkspaceLayout,
} from "../panels/registry";
import { isRobotPanel, robotMatch } from "../robot/robotSignals";
import { instruments, supportsInstrument, type DemoId } from "../telemetry/projects";

/** The panel picker, drag and drop and guided examples share initial bindings.
 * Video can only open an existing, unclaimed track. */
export function createPanel(
  type: PanelType, inner: WorkspaceLayout, project: DemoId | undefined,
  channels: ChannelLike[], tracks: number[],
): PanelInstance | undefined {
  let bindId: number | null = null;
  if (type === "video") {
    const bound = new Set([...idsOf(inner.tree)].map(id => inner.windows[id])
      .filter(w => w?.type === "video").map(w => w.bindId));
    const track = tracks.find(id => !bound.has(id));
    if (track == null) return;
    bindId = track;
  } else if (supportsInstrument(project, type)) {
    const target = instruments.find(p => p.type === type);
    bindId = channels.find(c => c.topic === target?.topic)?.id ?? null;
  } else if (isRobotPanel(type)) {
    bindId = robotMatch(type, channels)?.id ?? null;
  } else if (type === "raw" || type === "inspect") {
    bindId = pickRawChannel(channels)?.id ?? null;
  } else if (type === "map") {
    bindId = pickGpsChannel(channels)?.id ?? null;
  } else if (type === "scene3d" || type === "trajectory") {
    bindId = pickSceneChannel(channels)?.id ?? null;
  } else if (type === "image") {
    bindId = pickImageChannel(channels)?.id ?? null;
  }
  const id = nextPanelId(type, Object.keys(inner.windows));
  const settings = type === "map" ? { mapPrimary: { topic: channels.find(c => c.id === bindId)?.topic } } : undefined;
  return { id, type, bindId, settings };
}
