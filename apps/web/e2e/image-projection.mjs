/**
 * B8 图像 3D 投影 e2e：相机标定解析 + 投影精度 + 视锥回投。
 *
 * drive 样例里没有标定话题（老私有样例的 cameraparam 通道公开样例不发布），
 * 所以这里自己按 sensor_msgs/CameraInfo 的 CDR 布局拼一份字节（640×360，fx=fy=420），
 * 走产品同一条 parseCameraCalibration（自动识别 → camerainfo 分支）+ 投影链路。
 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1500);

const r = await page.evaluate(async () => {
  const { parseCameraCalibration, projectPoint, frustumCorners } = await import("/src/scene/camera.ts");
  // 拼 sensor_msgs/CameraInfo 的 CDR 字节（封装头 + header + h/w + distortion_model + D[] + K[9] + R[9] + P[12]，全部小端）
  const fid = new TextEncoder().encode("camera_front\0");
  const bytes = new Uint8Array(325);
  bytes[1] = 1;
  const dv = new DataView(bytes.buffer);
  let pos = 4; // 0..3 CDR 封装头
  dv.setUint32(pos, 0, true); pos += 4; // stamp.sec
  dv.setUint32(pos, 0, true); pos += 4; // stamp.nanosec
  dv.setUint32(pos, fid.length, true); pos += 4;
  bytes.set(fid, pos); pos += fid.length;
  pos = Math.ceil(pos / 4) * 4;
  dv.setUint32(pos, 360, true); pos += 4; // height
  dv.setUint32(pos, 640, true); pos += 4; // width
  dv.setUint32(pos, 10, true); pos += 4;
  bytes.set(new TextEncoder().encode("plumb_bob\0"), pos); pos += 12;
  dv.setUint32(pos, 0, true); pos += 4;
  pos = 4 + Math.ceil((pos - 4) / 8) * 8;
  for (const v of [420, 0, 320, 0, 420, 180, 0, 0, 1]) { dv.setFloat64(pos, v, true); pos += 8; } // K
  for (const v of [1, 0, 0, 0, 1, 0, 0, 0, 1]) { dv.setFloat64(pos, v, true); pos += 8; } // R
  for (const v of [420, 0, 320, 0, 0, 420, 180, 0, 0, 0, 1, 0]) { dv.setFloat64(pos, v, true); pos += 8; } // P
  const calib = parseCameraCalibration(bytes);
  if (!calib) return { parsed: false };
  // 精度验证：取视锥角点（保证在相机前方），手算与 projectPoint 对照
  const p3 = frustumCorners(calib, 8)[1];
  const t = calib.t;
  const x = t[0] * p3[0] + t[1] * p3[1] + t[2] * p3[2] + t[3];
  const y = t[4] * p3[0] + t[5] * p3[1] + t[6] * p3[2] + t[7];
  const z = t[8] * p3[0] + t[9] * p3[1] + t[10] * p3[2] + t[11];
  const u = (calib.k[0] * x) / z + calib.k[2];
  const v = (calib.k[4] * y) / z + calib.k[5];
  const p = projectPoint(calib, p3);
  const err = Math.hypot(p.u - u, p.v - v);
  // 相机中心反投影回去应落在图像四角
  const corners = frustumCorners(calib, 8);
  const back = corners.map((c) => projectPoint(calib, c));
  const cornerErr = Math.max(...back.map((b, i) => {
    const px = [0, calib.width, calib.width, 0][i];
    const py = [0, 0, calib.height, calib.height][i];
    return Math.hypot(b.u - px, b.v - py);
  }));
  return {
    parsed: true,
    source: calib.source,
    size: `${calib.width}x${calib.height}`,
    fx: +calib.k[0].toFixed(2),
    fy: +calib.k[4].toFixed(2),
    cx: +calib.k[2].toFixed(2),
    cy: +calib.k[5].toFixed(2),
    err: +err.toFixed(6),
    cornerErr: +cornerErr.toFixed(4),
  };
});
console.log("相机标定:", JSON.stringify(r));
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok = r.parsed && r.source === "camerainfo" && r.err < 1e-6 && r.cornerErr < 1e-3 && errors.length === 0;
console.log(ok ? "OK 图像 3D 投影（标定解析+投影精度+视锥回投）通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
