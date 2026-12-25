// Node.js 22.18+。两份合成标定。仅测现有解析入口，失败退出 1。
import { parseCameraCalibration } from "../src/scene/camera.ts";

const fixtures = {
  // rosbags ROS2_HUMBLE 序列化 sensor_msgs/msg/CameraInfo，带标准 D/K/R/P 和空 ROI。
  camerainfo: "AAEAAAwAAADIAQAADgAAAGZyb250X29wdGljYWwAAABoAQAAgAIAAAoAAABwbHVtYl9ib2IAAAAFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQH9AAAAAAAAAAAAAAAAAAAB0QAAAAAAAAAAAAAAAAABAf0AAAAAAAIBmQAAAAAAAAAAAAAAAAAAAAAAAAAAAAADwPwAAAAAAAPA/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8D8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADwPwAAAAAAQH9AAAAAAAAAAAAAAAAAAAB0QAAAAAAAAAAAAAAAAAAAAAAAAAAAAEB/QAAAAAAAgGZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8D8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  // 按 foxglove.CameraCalibration 字段编码。宽高 fixed32，D/K 为 packed double，frame_id 为字段 9。
  foxglove: "FYACAAAdaAEAACIJcGx1bWJfYm9iKigAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMkgAAAAAAEB/QAAAAAAAAAAAAAAAAAAAdEAAAAAAAAAAAAAAAAAAQH9AAAAAAACAZkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8D9KDWZyb250X29wdGljYWw=",
};
const K = [500, 0, 320, 0, 500, 180, 0, 0, 1];
for (const [source, b64] of Object.entries(fixtures)) {
  const bytes = Buffer.from(b64, "base64");
  const result = parseCameraCalibration(bytes);
  const pass = result?.source === source && result.width === 640 && result.height === 360
    && result.frameId === "front_optical" && result.d.length === 5
    && result.d.every((v) => v === 0) && K.every((v, i) => v === result.k[i]);
  console.log({ source, bytes: bytes.length, result, pass });
  if (!pass) process.exitCode = 1;
}
