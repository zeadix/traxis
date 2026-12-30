import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
const layout = JSON.parse(readFileSync("public/samples/drive/layout.json", "utf8"));
const row = (children) => ({ type: "split", direction: "row", children, splitPercentages: [50, 50] });
const ids = ["wall", "signals", "inspect", "health"];
const windows = Object.fromEntries(ids.map((id) => [id, { id, type: id, bindId: null }]));
windows.signals.bindId = 12;
windows.signals.settings = { pa: "speed_kph" };
windows.inspect.bindId = 6;
layout.inner = {
  version: 1,
  windows,
  tree: {
    type: "split",
    direction: "column",
    children: [row(ids.slice(0, 2)), row(ids.slice(2))],
    splitPercentages: [50, 50],
  },
};
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1650, height: 1040 }, acceptDownloads: true });
const errors = [];
page.on("pageerror", (e) => {
  errors.push(e.message);
  console.log(e.message);
});
const url = new URL(process.env.APP_URL ?? "http://localhost:5183");
url.searchParams.set("pkg", "/samples/drive");
url.searchParams.set("theme", "dark");
url.searchParams.set("lang", "zh");
url.searchParams.set("t", "6");
const panel = (type) => page.locator('[data-panel-type="' + type + '"]');
async function load() {
  url.searchParams.set("layout", Buffer.from(JSON.stringify(layout)).toString("base64url"));
  await page.goto(url.href);
}
page.setDefaultTimeout(12000);
try {
  await load();
  await panel("wall").locator("canvas[data-pts-us]").nth(3).waitFor();
  await panel("signals").locator("canvas").waitFor();
  await panel("inspect").locator("tbody tr").first().waitFor();
  const wall = panel("wall");
  await wall.locator("img[data-pts-us]").nth(1).waitFor();
  const sync = wall.getByRole("button", { name: /^画面间最大差$|^View spread$/ });
  await sync.click();
  const syncBar = wall.locator("[data-camera-sync]");
  await syncBar.getByText(/6\/6/).waitFor();
  const csv = page.waitForEvent("download");
  await syncBar.locator("button").click();
  const rows = readFileSync(await (await csv).path(), "utf8")
    .trim()
    .split(/\r?\n/);
  assert.match(rows[0], /offset_ms/);
  assert.equal(rows.length % 6, 1);
  assert.ok(rows.length >= 7);
  await sync.click();
  await wall.locator("header").first().dblclick();
  await wall.locator(".is-main").waitFor();
  await wall.getByRole("button", { name: /只看主画面|Solo primary/ }).click();
  assert.equal(await wall.locator("[data-camera]").count(), 1);
  await wall.getByRole("button", { name: /^平铺$|^Grid$/ }).click();
  await wall.locator("canvas[data-pts-us]").nth(3).waitFor();
  const shot = page.waitForEvent("download");
  await wall.getByRole("button", { name: "PNG", exact: true }).click();
  assert.ok((await shot).suggestedFilename().endsWith(".png"));
  const recording = wall.getByRole("button", { name: /录制全组|Record grid/ });
  if (await recording.count()) {
    await recording.click();
    const during = page.waitForEvent("download");
    await wall.getByRole("button", { name: "PNG", exact: true }).click();
    assert.match((await during).suggestedFilename(), /\.png$/);
    await page.waitForTimeout(450);
    const clip = page.waitForEvent("download");
    await wall.getByRole("button", { name: /^停止$|^Stop$/ }).click();
    const file = await clip;
    assert.match(file.suggestedFilename(), /\.(webm|mp4)$/);
    assert.ok(readFileSync(await file.path()).length > 512);
  }
  const sig = panel("signals");
  await sig.locator("select:has(option[value=fft])").selectOption("fft");
  await sig.locator("canvas").waitFor();
  await page.evaluate(() =>
    Object.defineProperty(window, "LanguageModel", {
      configurable: true,
      value: {
        availability: async () => "available",
        create: async () => ({ prompt: async () => "> 0 for 1000 ms", destroy: () => {} }),
      },
    }),
  );
  await sig.locator("form input").fill("show positive values for one second");
  await sig.getByRole("button", { name: /拟定条件|Suggest rule/ }).click();
  await page.waitForFunction(
    () => document.querySelector("[data-panel-type=signals] form input")?.value === "> 0 for 1000 ms",
  );
  await sig.locator("form input").fill("超过 0 持续 1 秒");
  await sig.locator("form button").first().click();
  await sig.locator(".xv-lab-events button").nth(1).click();
  const health = panel("health");
  await health.locator("input[type=search]").fill("/vehicle/state");
  await health.locator("select").first().selectOption("publish");
  await health.locator(".xv-btn--primary").click();
  await health.locator("[data-health-results] tbody tr").first().waitFor();
  const topicCell=health.locator("[data-health-results] tbody td").first();
  assert.ok(await topicCell.evaluate(el=>el.clientWidth>=120 && el.clientHeight<65));
  await health.getByRole("button",{name:/全部指标|All metrics/}).click();
  await health.locator("[data-health-results] th").last().waitFor();
  await health.getByRole("button",{name:/主要指标|Key metrics/}).click();
  assert.ok(
    Number(await health.locator("[data-health-results] tbody td").nth(2).innerText()) > 1,
    await health.innerText(),
  );
  const timing = health.locator("[data-health-sync]");
  await timing.locator("summary").click();
  const exportTiming = timing.getByRole("button", { name:"CSV" });
  assert.equal(await exportTiming.isDisabled(),true);
  await health.locator("input[type=search]").fill("/vehicle/");
  await health.locator("select").first().selectOption("log");
  await health.locator(".xv-btn--primary").click();
  const reference = timing.getByLabel("参考话题");
  const peer = timing.getByLabel("对照话题");
  await reference.selectOption({label:"/vehicle/state"});
  await peer.selectOption({label:"/vehicle/wheels"});
  assert.match(await timing.locator("[data-clock-pairs]").innerText(), /配对 [1-9]\d* ·/);
  const [timeCsv] = await Promise.all([page.waitForEvent("download"),exportTiming.click()]);
  const timeRows = readFileSync(await timeCsv.path(),"utf8").trim().split(/\r?\n/);
  assert.match(timeRows[0], /peer_minus_reference_ns/);
  assert.ok(timeRows.length > 2 && timeRows.slice(1).every(row=>row.startsWith('"/vehicle/state","/vehicle/wheels","log",')));
  const inspect = panel("inspect");
  await inspect.getByRole("button", { name: /上一条|Previous/ }).click();
  await inspect.locator("thead").getByText("A", { exact: true }).waitFor();
  await inspect
    .getByRole("button", { name: /数组|Arrays/ })
    .first()
    .click();
  await inspect.locator("tbody button").first().click();
  await inspect.locator("tbody tr[aria-selected=true]").first().waitFor();
  await timing.getByRole("button",{name:/定位最大偏差/}).click();
  await page.screenshot({ path: "/tmp/xv-workbench.png" });
  layout.inner = {
    version: 1,
    tree: "library",
    windows: { library: { id: "library", type: "library", bindId: null } },
  };
  await load();
  await panel("library").locator("tbody tr").first().waitFor();
  await panel("library")
    .getByRole("button", { name: /收录本记录|Index recording/ })
    .click();
  assert.match(await panel("library").innerText(), /超过 0/);
  const writes = [];
  await page.route("**/team/recordings.json", async (route) => {
    const req = route.request();
    if (req.method() === "GET")
      return route.fulfill({ json: { format: "xvdata-recordings/1", recordings: [] }, headers: { etag: '"v1"', "X-Traxis-Role":"editor" } });
    writes.push([req.headers()["if-match"], req.postDataJSON()]);
    return route.fulfill({ status: writes.length === 1 ? 412 : 204 });
  });
  await panel("library")
    .getByRole("button", { name: /^团队索引$|^Team index$/ })
    .click();
  const team = panel("library").locator("[data-team-catalog]");
  for (const status of [/已更新|changed/, /已提交|Submitted/]) {
    await team.getByRole("button", { name: /读取团队|Read team/ }).click();
    await team.getByRole("button", { name: /发布当前|Publish current/ }).click();
    await team.getByRole("status").filter({ hasText: status }).waitFor();
  }
  assert.equal(writes.length, 2);
  assert.equal(writes[0][0], '"v1"');
  assert.equal(writes[1][1].recordings.length, 1);
  assert.ok(writes[1][1].recordings[0].events.length > 0);
  await page.unroute("**/team/recordings.json");
  const restore=[];
  let changes=0;
  await page.route("**/team/recordings.json*",route=>{
    const req=route.request();
    if(req.method()==="PUT"){
      restore.push([req.headers()["if-match"],req.postDataJSON().recordings]);
      return route.fulfill({status:204});
    }
    const query=new URL(req.url()).search;
    if(query==="?history")return route.fulfill({json:[{id:1,saved:"2026-01-01 00:00:00"}]});
    if(query==="?revision=1")return route.fulfill({json:{format:"xvdata-recordings/1",recordings:[]}});
    if(req.headers()["x-traxis-delta"]==='"v2"'){
      assert.equal(req.headers()["if-none-match"],'"v2"');
      changes++;
      return route.fulfill({json:{format:"traxis-delta/1",base:'"v2"',sequence:[0]},headers:{ETag:'"v3"',"X-Traxis-Role":"admin"}});
    }
    return route.fulfill({json:writes[1][1],headers:{ETag:'"v2"', "X-Traxis-Role":"admin"}});
  });
  await team.getByRole("button",{name:/读取团队|Read team/}).click();
  await team.getByRole("button",{name:/读取团队|Read team/}).click();
  await team.getByRole("button",{name:/历史版本|Revision history/}).click();
  assert.equal(changes,1);
  await team.locator("select").selectOption("1");
  page.once("dialog",d=>d.accept());
  await team.getByRole("button",{name:/恢复整个索引|Restore full index/}).click();
  await team.getByRole("status").filter({hasText:/已提交|Submitted/}).waitFor();
  assert.deepEqual(restore,[['"v3"',[]]]);
  await panel("library")
    .getByRole("button", { name: /^团队索引$|^Team index$/ })
    .click();
  await panel("library").locator("form input").fill("speed_kph 超过 30 持续 1 秒");
  await panel("library").locator("form button").first().click();
  await panel("library")
    .getByText(/vehicle\/state · speed_kph/)
    .first()
    .waitFor();
  await page.keyboard.press("Control+k");
  const command = page.locator(".xv-palette__backdrop input");
  await command.fill("按数据生成复盘布局");
  await page.getByText("按数据生成复盘布局", {exact:true}).first().click();
  await panel("wall").locator("canvas[data-pts-us]").nth(3).waitFor();
  await panel("signals").locator("canvas").waitFor();
  await panel("wall").locator("img[data-pts-us]").nth(1).waitFor();
  await page.screenshot({ path: "/tmp/xv-auto-review.png" });
  await page.keyboard.press("Control+z");
  await panel("library").waitFor();
  console.log("OK indexed query, review layout, undo");
  layout.inner = {
    version: 1,
    tree: row(["scene", "diagnostics"]),
    windows: {
      scene: { id: "scene", type: "scene3d", bindId: 28 },
      diagnostics: { id: "diagnostics", type: "diagnostics", bindId: null },
    },
  };
  await load();
  await panel("diagnostics").locator("summary").first().waitFor();
  const scene = panel("scene3d");
  await page.waitForFunction(() => Number(document.querySelector("[data-scene-points]")?.dataset.scenePoints) > 0);
  await scene.getByRole("button", {name:/点云工具|Point cloud tools/}).first().click();
  const ply = page.waitForEvent("download");
  await scene.getByRole("button", {name:"PLY",exact:true}).first().click();
  assert.match((await ply).suggestedFilename(), /\.ply$/);
  const initialPoints = await page.evaluate(() => window.__xvScene.points.vertexCount);
  await scene.locator("input[type=file]").setInputFiles({
    name: "a.ply",
    mimeType: "text/plain",
    buffer: Buffer.from(
      "ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n1 2 3\n",
    ),
  });
  await page.waitForFunction((n) => window.__xvScene.points.vertexCount === n + 1, initialPoints);
  console.log("OK native ROS diagnostic, PointCloud2, PLY export and overlay");
  layout.inner = {
    version: 1,
    tree: row(["primary", "secondary"]),
    windows: {
      primary: { id: "primary", type: "video", bindId: 0 },
      secondary: { id: "secondary", type: "version", bindId: null },
    },
  };
  await load();
  await panel("video").locator("canvas[data-pts-us]").waitFor();
  await page
    .getByRole("button", { name: /^对比$|^Compare$/ })
    .first()
    .click();
  await page.locator('input[placeholder*="对比包"],input[placeholder*="Compare package"]').fill("/samples/drive");
  await page
    .getByRole("button", { name: /^载入$|^Load$/ })
    .first()
    .click();
  const secondary = panel("version");
  // Paused seeks may show a GOP preview first. Assert the exact, settled
  // 6-second master and 5-second source timestamps, not the preview.
  const base =
    Number(JSON.parse(readFileSync("public/samples/drive/manifest.json", "utf8")).time.start_ns) / 1000 + 6e6;
  const masterFrame = 'canvas[data-pts-us="' + base + '"]';
  await panel("video").locator(masterFrame).waitFor();
  await secondary.locator(masterFrame).waitFor();
  const offset = secondary.locator("input[type=number]");
  await offset.fill("");
  await offset.press("Escape");
  assert.equal(await offset.inputValue(),"0");
  await offset.fill("1000");
  await offset.press("Enter");
  await secondary.locator(masterFrame + '[data-source-pts-us="' + (base - 1e6) + '"]').waitFor();
  await panel("video").locator(masterFrame).waitFor();
  await secondary.locator("select").nth(1).selectOption("scene3d");
  await secondary.locator("select").nth(2).selectOption("28");
  await page.waitForFunction(() => Number(document.querySelector("[data-scene-points]")?.dataset.scenePoints) > 0);
  console.log("OK synchronized independent source video and 3D");
  assert.deepEqual(errors, []);
  console.log("OK camera wall, PNG, FFT, event annotation, publish clock, diff, array ID, recording index");
} catch (err) {
  await page.screenshot({ path: "/tmp/xv-error.png" });
  console.log(err);
  console.log((await page.locator("body").innerText()).slice(0, 1600));
  throw err;
} finally {
  await browser.close();
}
