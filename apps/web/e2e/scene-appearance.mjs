/** Only the built-in synthetic quadruped. No recording or screenshots are saved. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { skinIds } from "./lib/skins.mjs";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
page.setDefaultTimeout(12_000);
const errors = [];
page.on("pageerror", e => errors.push(e.message));
const drawer = page.locator(".xv-scene-style");
const at = selector => drawer.locator(selector);
const scene = (theme, preset = "standard") =>
  page.locator(`.xv-scene[data-scene-theme="${theme}"][data-scene-preset="${preset}"]`).waitFor();
const fold = async name => {
  const section = at(`[data-scene-section="${name}"]`);
  await section.locator(":scope > summary").click();
  return section;
};
try {
  await page.goto(new URL("?sample=quad-load&lang=en&theme=light&skin=cloud", base).href);
  await scene("light");
  await page.locator(".xv-panel-kind--scene3d .xv-panel-settings-btn").click();
  await drawer.waitFor();
  const mode = at("select[data-scene-mode]");
  const preset = at("select[data-scene-preset]");
  const backdrop = at("select[data-scene-backdrop]");
  const strength = at("input[data-scene-gradient]");
  const heading = at(":scope > summary");
  const assertClosed = async () => {
    await heading.waitFor();
    assert.equal(await drawer.evaluate(el => el.open), false);
    assert.equal(await mode.isVisible(), false);
    assert.equal(await at("[data-scene-reset]").isVisible(), false);
    assert.equal(await page.locator("[data-open-models]").isVisible(), true);
  };
  await assertClosed();
  await heading.press("Enter");
  await mode.waitFor();
  const checkBodyColor = hex => page.waitForFunction(expected => {
    // The synthetic robot body is the first opaque box. Its retained vertex
    // color changes on the paused frame, without waiting for another message.
    const vertices = window.__xvScene?.meshes.cube.opaque.vertexData;
    return vertices && expected.every((channel, i) => Math.round(vertices[15 + i] * 255) === channel);
  }, hex.slice(1).match(/../g).map(s => parseInt(s, 16)));
  const settings = page.locator("#xv-app-settings");
  const menu = page.locator(".xv-look-toggle");
  const toggle = async () => {
    await page.locator(".xv-appbar .xv-theme-toggle").click();
    assert.equal(await settings.isVisible(), false);
  };
  const assertFits = async () => {
    const overflows = await drawer.evaluate(el => {
      const original = el.style.width;
      const issues = [];
      for (const width of [original, "180px", "280px"]) {
        el.style.width = width;
        for (const row of el.querySelectorAll(".sc-stack,.sc-row,.sc-slider,.sc-inline,.sc-pair,summary")) {
          if (row.scrollWidth > row.clientWidth + 1) issues.push([width, row.className, row.innerText.slice(0, 50)]);
        }
      }
      el.style.width = original;
      return issues;
    });
    assert.deepEqual(overflows, []);
  };
  const picker = (section, scheme) => section.locator(`input[data-scheme="${scheme}"]`).first();
  assert.equal(await mode.inputValue(), "follow");
  assert.equal(await backdrop.inputValue(), "twilight");
  assert.equal(await strength.inputValue(), "82");
  await backdrop.selectOption("soft");
  await strength.fill("41");
  await page.waitForFunction(()=>window.__xvSceneRef?.appearance?.backdrop==="soft" &&
    window.__xvSceneRef.appearance.gradientStrength===.41);
  await heading.press("Space");
  await assertClosed();
  assert.equal(await page.evaluate(()=>window.__xvSceneRef.appearance.gradientStrength),.41);
  await heading.click();
  assert.equal(await backdrop.inputValue(),"soft");
  assert.equal(await strength.inputValue(),"41");
  await backdrop.selectOption("flat");
  assert.equal(await strength.isDisabled(),true);
  assert.equal(await strength.inputValue(),"0");
  await backdrop.selectOption("horizon");
  assert.equal(await strength.inputValue(),"41");
  await toggle();
  await scene("dark");
  await mode.selectOption("light");
  await scene("light");
  await toggle();
  await scene("light");
  await mode.selectOption("dark");
  await scene("dark");
  await preset.selectOption("mechanical");
  await scene("dark", "mechanical");
  await preset.blur();
  await page.keyboard.press("Control+z");
  await scene("dark");
  await page.keyboard.press("Control+Shift+z");
  await scene("dark", "mechanical");
  await mode.selectOption("custom");
  await scene("light", "mechanical");
  const lights = await fold("lights");
  await lights.locator("input[type=range]").first().fill("42");
  const env = await fold("environment");
  const textColor = () => page.evaluate(() => {
    const value = getComputedStyle(document.documentElement).getPropertyValue("--xv-text").trim().toLowerCase();
    return value.length === 4 ? value.replace(/[^#]/g, "$&$&") : value;
  });
  await picker(env, "light").fill("#e4f1fd");
  await picker(env, "dark").fill("#070f22");
  await at("input[type=checkbox]").uncheck();
  const roles = await fold("roles");
  await roles.locator("select[data-scene-role]").selectOption("robot");
  await picker(roles, "light").fill("#1e3370");
  await picker(roles, "dark").fill("#fce4a0");
  await checkBodyColor("#1e3370");
  await roles.locator("select[data-scene-role]").selectOption("contact");
  await picker(roles, "light").fill("#0b556a");
  await roles.locator("select[data-scene-role]").selectOption("robot");
  await checkBodyColor("#1e3370");
  await toggle();
  await scene("dark", "mechanical");
  await checkBodyColor("#fce4a0");
  await toggle();
  await checkBodyColor("#1e3370");

  const cloud = await fold("cloud");
  await cloud.locator("[data-scene-cloud]").selectOption("field");
  await cloud.locator("input[list]").fill("intensity");
  await cloud.locator(".sc-range input").first().fill("1");
  await cloud.locator(".sc-range input").last().fill("-1");
  await cloud.getByRole("alert").waitFor();
  await cloud.locator(".sc-range input").last().fill("42");
  await cloud.getByRole("alert").waitFor({state:"hidden"});
  await cloud.locator("[data-scene-number=size]").fill("5");

  const topics = await fold("topics");
  const topic = topics.locator("select[data-scene-topic]");
  await topic.click();
  await page.locator(".xv-topic-search input").fill("   QUAD   STaTe  ");
  await page.keyboard.press("Enter");
  assert.equal(await topic.inputValue(), "/quad-load/state");
  await picker(topics, "light").fill("#465025");
  await checkBodyColor("#465025");
  const rules = await fold("rules");
  await rules.locator("[data-scene-field]").fill("feet.0.id");
  await rules.locator("[data-scene-value]").fill("FL");
  await rules.locator("[data-scene-add-rule]").click();
  await picker(rules, "light").fill("#075850");
  await checkBodyColor("#075850");
  await rules.locator("[data-scene-field]").fill("deviceType");
  await rules.locator("[data-scene-value]").fill("quadruped");
  await rules.locator("[data-scene-add-rule]").click();
  await picker(rules, "light").fill("#415c18");
  await rules.getByText("Move to first").click();
  await checkBodyColor("#415c18");
  await rules.getByRole("button", {name:"Delete rule"}).click();
  await checkBodyColor("#075850");
  await mode.selectOption("original");
  await scene("light", "standard");
  assert.ok(await preset.isDisabled());
  await mode.selectOption("custom");
  await scene("light", "mechanical");
  await checkBodyColor("#075850");
  const files = await fold("files");
  const [result] = await Promise.all([page.waitForEvent("download"), files.locator("[data-scene-export]").click()]);
  const parts = [];
  for await (const part of await result.createReadStream()) parts.push(part);
  const buffer = Buffer.concat(parts);
  const profile = JSON.parse(buffer);
  assert.equal(profile.light, .42);
  assert.equal(profile.backdrop, "horizon");
  assert.equal(profile.gradientStrength, .41);
  assert.deepEqual(profile.environment.skyTop, {light:"#e4f1fd", dark:"#070f22"});
  assert.deepEqual(profile.roles.robot.color, {light:"#1e3370", dark:"#fce4a0"});
  assert.equal(profile.roles.contact.color.light, "#0b556a");
  assert.deepEqual(profile.cloud, {mode:"field",field:"intensity",min:1,max:42,size:5});
  assert.equal(profile.topics["/quad-load/state"].rules[0].color.light, "#075850");
  const load = data => files.locator("input[type=file]").setInputFiles({
    name: "style.json", mimeType: "application/json", buffer: data,
  });
  await load(Buffer.from('{"mode":"dark","roles":{"robot":{"opacity":4}}}'));
  await files.getByRole("alert").waitFor();
  assert.equal(await mode.inputValue(), "custom");
  await checkBodyColor("#075850");
  await at("[data-scene-reset]").click();
  await scene("light");
  assert.equal(await backdrop.inputValue(),"twilight");
  assert.equal(await strength.inputValue(),"82");
  assert.equal(await mode.inputValue(), "follow");
  await load(buffer);
  await files.getByText("Style profile applied.").waitFor();
  assert.equal(await backdrop.inputValue(),"horizon");
  assert.equal(await strength.inputValue(),"41");
  await checkBodyColor("#075850");
  await scene("light", "mechanical");
  await fold("roles");
  await fold("cloud");
  await fold("topics");
  await fold("rules");
  await assertFits();
  for (const skin of skinIds) {
    const lang = skin === "cloud" ? "en" : "zh";
    await menu.click();
    await settings.locator(`[data-skin-option="${skin}"]`).click();
    assert.equal(await page.locator("html").getAttribute("data-skin"), skin);
    if (await settings.isVisible()) await menu.click();
    await page.locator(".xv-appbar .xv-language-select").selectOption(lang);
    await drawer.getByText(lang === "en" ? "3D appearance" : "3D 外观", { exact: true }).waitFor();
    await assertFits();
    const light = await env.locator("[data-scheme=light]").last().inputValue();
    const dark = await env.locator("[data-scheme=dark]").last().inputValue();
    assert.equal(light, await textColor());
    await toggle();
    await scene("dark", "mechanical");
    assert.equal(dark, await textColor());
    await assertFits();
    await toggle();
    await scene("light", "mechanical");
  }
  await page.locator(".xv-settings-drawer").getByRole("button", {name: "取消选择"}).click();
  await drawer.waitFor({state:"detached"});
  await page.locator(".xv-panel-kind--scene3d .xv-panel-settings-btn").click();
  await assertClosed();
  await checkBodyColor("#075850");
  await heading.click();
  assert.equal(await mode.inputValue(), "custom");
  await checkBodyColor("#075850");
  await fold("files");
  await load(Buffer.from('{"topics":{"/missing/topic":{"opacity":0.25}}}'));
  await files.getByText("已应用外观方案。").waitFor();
  await fold("topics");
  await topic.selectOption("/missing/topic");
  await topics.getByText(/当前数据源没有这个话题/).waitFor();
  assert.equal(await topics.locator("[data-scene-number=opacity]").inputValue(), "25");
  await topics.getByText("重置此话题").click();
  assert.equal(await topic.locator('option[value="/missing/topic"]').count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS 3D appearance, theme, overrides, rules and JSON round trip");
} catch (error) {
  console.error(errors, await drawer.count() ? await drawer.innerText() : (await page.locator("body").innerText()).slice(0, 360));
  throw error;
} finally {
  await browser.close();
}
