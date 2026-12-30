import { isBridgeImage } from "./bridgeImage.ts";
/**
 * ROS 通道 → 场景图元（P2 集成层）。
 *
 * 根据 schema 名分派适配器，返回 parseSceneUpdate 可消费的 entities。
 * 支持：LaserScan / Path / PoseStamped / PoseArray / Marker(Array) / OccupancyGrid
 */

import {
  adaptLaserScan,
  adaptMarkerArray,
  adaptOccupancyGrid,
  adaptMarker,
  adaptPath,
  adaptPoseArray,
  adaptPoseStamped,
  type AdaptedEntity,
  type RosLaserScan,
  type RosMarker,
  type RosMarkerArray,
  type RosOccupancyGrid,
  type RosPath,
  type RosPoseArray,
  type RosPoseStamped,
} from "./adapters.ts";
import type { FrameResolver } from "../scene/parse";

export interface RosDecoded {
  type: string;
  t: number;
  size: number;
  value: unknown;
}

/** rosToEntities 能出图元的消息类型（按类型短名判断，ROS1 与 ROS2 的类型名通用）。
 *  点云、图像、TF 不在其中：它们各有专门的路径，不是经适配器出图元。 */
const ROS_SCENE_SHORT_NAMES = new Set(["laserscan", "path", "posearray", "markerarray", "marker", "occupancygrid"]);

const stampedPose = /^geometry_msgs\/(?:msg\/)?PoseStamped$/i;
export function isRosPoseStamped(c?: { encoding?: string; schemaName?: string }): boolean {
  return (c?.encoding === "ros1" || c?.encoding === "cdr") && stampedPose.test(c.schemaName ?? "");
}

/** A standalone pose may use its own frame. A shared scene needs an explicit common frame. */
export function poseFrameReady(frame: string, fixed: string, standalone: boolean, resolve?: FrameResolver): boolean {
  if (!frame.trim()) return false;
  if (!fixed) return standalone;
  if (frame === fixed) return true;
  const transform = resolve?.(frame);
  return !!transform && transform.m.length === 9 && transform.t.length === 3 &&
    transform.m.every(Number.isFinite) && transform.t.every(Number.isFinite);
}

/** 该 schema 名是否是 3D 面板能直接出图元的 ROS 消息。 */
export function isRosSceneType(schemaName: string | undefined): boolean {
  if (!schemaName) return false;
  if (stampedPose.test(schemaName)) return true;
  const short = schemaName.split("/").pop()?.toLowerCase();
  return !!short && ROS_SCENE_SHORT_NAMES.has(short);
}

/** 该通道是不是「3D 面板能直接出图元的 ROS 消息」：类型要匹配，线格式还得是 ROS1 / ROS2 的。 */
export function isRosSceneChannel(c: { encoding?: string; schemaName?: string } | undefined): boolean {
  if (stampedPose.test(c?.schemaName ?? "")) return isRosPoseStamped(c);
  return !!c && !!c.encoding && c.encoding !== "json" && isRosSceneType(c.schemaName);
}

/** 该通道是不是 ROS 的 tf2_msgs/TFMessage（ROS1 写作 tf/tfMessage，ROS2 写作 tf2_msgs/msg/TFMessage）。 */
export function isRosTfChannel(c: { encoding?: string; schemaName?: string } | undefined): boolean {
  return !!c && !!c.encoding && c.encoding !== "json" && c.schemaName?.split("/").pop()?.toLowerCase() === "tfmessage";
}

/** 该通道是不是 ROS 的图像消息：sensor_msgs/Image（原始像素）或 CompressedImage（压缩图）。 */
export function isRosImageChannel(c: { kind?: string; encoding?: string; schemaName?: string } | undefined): boolean {
  if (!c?.encoding) return false;
  if (c.encoding === "json") return c.kind === "image" && isBridgeImage(c);
  const short = c.schemaName?.split("/").pop()?.toLowerCase();
  return short === "image" || short === "compressedimage";
}

/** 把 ROS 解码结果转成场景实体（不支持的类型返回空）。 */
export function rosToEntities(decoded: RosDecoded): AdaptedEntity[] {
  const t = decoded.type.toLowerCase();
  try {
    if (stampedPose.test(t)) {
      const entity = adaptPoseStamped(decoded.value as RosPoseStamped);
      return entity ? [entity] : [];
    }
    if (t.includes("laserscan")) {
      return [adaptLaserScan(decoded.value as RosLaserScan)];
    }
    if (t.includes("path") && !t.includes("posearray")) {
      return [adaptPath(decoded.value as RosPath)];
    }
    if (t.includes("posearray")) {
      return [adaptPoseArray(decoded.value as RosPoseArray)];
    }
    if (t.includes("markerarray")) {
      return adaptMarkerArray(decoded.value as RosMarkerArray);
    }
    if (t.includes("marker")) {
      return [adaptMarker(decoded.value as RosMarker)];
    }
    if (t.includes("occupancygrid")) {
      return [adaptOccupancyGrid(decoded.value as RosOccupancyGrid)];
    }
  } catch {
    return [];
  }
  return [];
}
