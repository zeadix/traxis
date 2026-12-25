import { STRINGS, t, type StringKey } from "../i18n.ts";

// Match only diagnostics emitted by the WASM and browser readers. Keep
// unknown messages, user-supplied frame IDs, schemas and paths intact.
const known = new Map<string, StringKey>();
for (const key of [
  "scene.noMessage", "scene.noBlockMessage", "scene.badChannel", "scene.badTrack", "scene.noTrack",
  "scene.emptyTrack", "tf.noRoot", "tf.emptyTree", "tf.unsupportedTrack", "live.tfNone",
  "image.noCompressed", "image.noRaw", "image.invalidDimensions", "image.overflow", "image.tooLarge",
  "image.badI420", "image.badUYVY", "image.cropError", "image.shortHeader", "video.errorRecorder",
  "scene3d.noLiveCloud", "image.unsupportedLive", "image.rawInteger",
] as const) {
  known.set(STRINGS.zh[key], key);
  known.set(STRINGS.en[key], key);
}
known.set("Missing image", "compare.noImage");
known.set("EncodingError: The source image cannot be decoded.", "image.decode");

export function visualFeedback(message: string) {
  if (!message) return "";
  const raw = message.replace(/^Error:\s*/, "");
  const key = known.get(raw);
  if (key) return t(key);
  const roots = /^检测到多个根 (\[.*\])，取 (.+)$/.exec(raw);
  if (roots) return t("tf.multiple", { roots: roots[1], frame: roots[2] });
  const fixed = /^fixed frame (.+) 不在 TF 树中$/.exec(raw);
  if (fixed) return t("live.tfFixedMissing", { fixed: fixed[1] });
  const cycle = /^帧 (.+) 上溯检测到环$/.exec(raw);
  if (cycle) return t("tf.cycle", { frame: cycle[1] });
  const pack = /^pack 数据未装载：(.+)$/.exec(raw);
  if (pack) return t("scene.packMissing", { path: pack[1] });
  const image = /^图像编码不支持：(.+)$/.exec(raw);
  if (image) return t("image.encoding", { encoding: image[1] });
  const pixels = /^不支持的像素编码：(.+)$/.exec(raw);
  if (pixels) return t("image.pixelEncoding", { encoding: pixels[1] });
  const schema = /^不是图像消息 sensor_msgs\/Image 或 CompressedImage：(.+)$/.exec(raw);
  if (schema) return t("image.invalidSchema", { schema: /^（无 schema）$/.test(schema[1]) ? t("image.noSchema") : schema[1] });
  const count = /^像素数据不够：需要 (\d+) 字节，实际 (\d+)$/.exec(raw);
  if (count) return t("image.truncated", { need: count[1], got: count[2] });
  const stride = /^step（(\d+)）小于一行像素所需的 (\d+) 字节$/.exec(raw);
  if (stride) return t("image.shortRow", { step: stride[1], row: stride[2] });
  return message;
}
