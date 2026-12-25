import type { PanelInstance, WorkspaceLayout, ChannelLike } from "./registry";
import { isImageChannel, pickGpsChannel } from "./registry";
import { isRosSceneChannel } from "../ros/scene";
import { seedSeries } from "../plotSeed";
import type { MosaicNode } from "../dock/types";
export function reviewLayout(channels: ChannelLike[], tracks: number[]): WorkspaceLayout {
  const windows: Record<string, PanelInstance> = {};
  const add = (type: PanelInstance["type"], bindId: number | null = null, settings?: PanelInstance["settings"]) => {
    const id = "review-" + type;
    windows[id] = { id, type, bindId, settings };
    return id;
  };
  const split = (direction: "row" | "column", a: MosaicNode<string>, b: MosaicNode<string>): MosaicNode<string> => ({
    type: "split",
    direction,
    children: [a, b],
    splitPercentages: [52, 48],
  });
  const visuals: string[] = [];
  if (tracks.length || channels.some(isImageChannel)) visuals.push(add("wall"));
  const scene = channels.filter(
    (c) => c.recommendedPanel === "scene3d" || isRosSceneChannel(c) || /PointCloud|SceneUpdate|MarkerArray/.test(c.schemaName ?? ""),
  );
  const primary = scene.find((c) => /SceneUpdate/.test(c.schemaName ?? "")) ?? scene[0];
  if (primary) {
    const cloud = scene.find((c) => /PointCloud/.test(c.schemaName ?? ""));
    visuals.push(
      add("scene3d", primary.id, { sceneChannels: cloud && cloud !== primary ? [primary.id, cloud.id] : [primary.id] }),
    );
  }
  const series = seedSeries(channels.filter((c) => !["video", "image", "pointcloud"].includes(c.kind ?? "")));
  const right: string[] = [];
  if (series) right.push(add("signals", series.channelId, { pa: series.path }));
  const tabs = [add("health"), add("library")];
  const gps = pickGpsChannel(channels);
  if (gps) {
    const map=add("map",gps.id,{mapPrimary:{topic:gps.topic}});
    if (visuals.length<2) visuals.unshift(map);
    else tabs.push(map);
  }
  if (channels.some((c) => /DiagnosticArray/.test(c.schemaName ?? ""))) tabs.push(add("diagnostics"));
  const raw =
    channels.find((c) => c.encoding === "json" && c.recommendedPanel === "scene3d") ??
    channels.find((c) => c.encoding === "json");
  if (raw) tabs.push(add("inspect", raw.id));
  const tools: MosaicNode<string> = { type: "tabs", tabs, activeTabIndex: 0 };
  const side = right.length ? split("column", right[0], tools) : tools;
  const main = visuals.length > 1 ? split("column", visuals[0], visuals[1]) : visuals[0];
  return { version: 1, windows, tree: main ? split("row", main, side) : side };
}
