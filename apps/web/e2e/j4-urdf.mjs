/**
 * J4 3D 增强 e2e：URDF 模型随 TF + 自定义 3D 图层。
 *  - sidecar robot.urdf 随包走：目录包 = 包目录下的 robot.urdf。把公开样例 /samples/drive 拷到
 *    .dev-samples/j4-urdf/（dev 服与静态服务都按 /j4-urdf 提供），先无 sidecar 开基线，
 *    再写 robot.urdf 重载——统计行出现「URDF 2 个连杆 · 3 个视觉图元」，盒/球/柱各比基线多 1
 *    （map 盒 1 + base_link 柱 1 + 球 1；链接名对齐公开样例的 TF 帧 map → base_link）；
 *  - 签名不含播放头（无图层时）：保持「无新消息不重建」的性能优化（统计行不变即证明没重建错误）；
 *  - API 3 沙箱动态注册图层：注册后场景立即重建，计数再增。
 */
import { chromium } from "playwright";
import fs from "node:fs";

const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};
const errors = [];
const watch = (page) => {
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (t.includes("element.ref") || t.includes('unique "key" prop')) return;
    if (t.includes("VideoFrame was garbage collected")) return;
    errors.push("C: " + t.slice(0, 140));
  });
};

// 临时目录包：公开样例的一份拷贝 + 自己的 robot.urdf sidecar（结束即删）
fs.mkdirSync(".dev-samples", {recursive:true});
const TMP = fs.mkdtempSync(".dev-samples/j4-urdf-");
const PKG_URL = TMP.slice(".dev-samples".length);
// 链接名对齐 /samples/drive 的 TF 树（map 根 + base_link 车身），实体 frame_id = 链接名 → TF 求值定位
const URDF = `<?xml version="1.0"?>
<robot name="drive-bot">
  <material name="body_mat">
    <color rgba="0.25 0.75 0.35 1"/>
  </material>
  <link name="map">
    <visual>
      <geometry><box size="1.2 0.8 0.4"/></geometry>
      <origin xyz="0 0 0.2" rpy="0 0 0"/>
      <material name="body_mat"/>
    </visual>
  </link>
  <link name="base_link">
    <visual>
      <geometry><cylinder radius="0.25" length="0.6"/></geometry>
      <origin xyz="0 0 0" rpy="1.5707963 0 0"/>
      <material name="body_mat"/>
    </visual>
    <visual>
      <geometry><sphere radius="0.15"/></geometry>
      <origin xyz="0.4 0 0.3" rpy="0 0 0"/>
      <material name="body_mat"/>
    </visual>
  </link>
  <joint name="body_joint" type="revolute">
    <parent link="map"/>
    <child link="base_link"/>
    <origin xyz="0.1 0 0.5" rpy="0 0 0"/>
    <axis xyz="0 0 1"/>
    <limit lower="-1" upper="1" effort="0" velocity="0"/>
  </joint>
</robot>
`;

const readSceneStats = (page) =>
  page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("3D"),
    );
    return tile?.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats") ?? "";
  });

try {
  fs.cpSync("public/samples/drive", TMP, { recursive: true });

  // 基线：无 sidecar
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  watch(page);
  await page.goto(`http://localhost:5183/?pkg=${PKG_URL}&theme=dark`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(2500);
  const baseText = await readSceneStats(page);
  const num = (re) => Number(re.exec(baseText)?.[1] ?? -1);
  const baseBoxes = num(/盒 (\d+)/);
  const baseSpheres = num(/球 (\d+)/);
  const baseCyls = num(/柱 (\d+)/);
  check("基线打开（无 URDF）", baseBoxes >= 0 && !baseText.includes("URDF"), `盒=${baseBoxes} 球=${baseSpheres} 柱=${baseCyls}`);

  // 写 sidecar → 重载 → URDF 生效
  fs.writeFileSync(`${TMP}/robot.urdf`, URDF);
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
    await page.waitForTimeout(2500);
    const withUrdf = await readSceneStats(page);
    const boxes = Number(/盒 (\d+)/.exec(withUrdf)?.[1] ?? -1);
    const spheres = Number(/球 (\d+)/.exec(withUrdf)?.[1] ?? -1);
    const cylinders = Number(/柱 (\d+)/.exec(withUrdf)?.[1] ?? -1);
    check(
      "URDF sidecar 自动加载（信息行 + 图元计数各增 1）",
      withUrdf.includes("URDF 2 个连杆 · 3 个视觉图元") &&
        boxes === baseBoxes + 1 && spheres === baseSpheres + 1 && cylinders === baseCyls + 1,
      `盒 ${baseBoxes}→${boxes} 球 ${baseSpheres}→${spheres} 柱 ${baseCyls}→${cylinders}`,
    );

    // Install a sandbox layer while paused, then verify that uninstall removes it.
    await page.evaluate(() => window.__xvExt.installFromRegistry(new URL("/registry/registry.json",location.href).href,"origin-marker"));
    const waitSpheres = count => page.waitForFunction(expected =>
      Number(/球 (\d+)/.exec(document.querySelector("[data-scene-stats]")?.dataset.sceneStats ?? "")?.[1]) === expected,
      count, {timeout:10000});
    await waitSpheres(spheres + 1);
    check("沙箱标记层增加一个球", (await readSceneStats(page)).includes("球 " + (spheres + 1)));
    await page.evaluate(() => window.__xvExt.remove("origin-marker"));
    await waitSpheres(spheres);
    check("卸载恢复图元数量", (await readSceneStats(page)).includes("球 " + spheres));
  } finally {
    fs.rmSync(`${TMP}/robot.urdf`, { force: true });
  }

  check("无 JS 错误", errors.length === 0, errors.slice(0, 2).join(" | "));
  await page.close();
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL J4 3D 增强：${failed} 项未通过` : `OK J4 3D 增强全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
