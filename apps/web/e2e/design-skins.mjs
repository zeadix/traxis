/** Verify skin registration, legacy preferences, color modes and open 3D panels. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { skinIds } from "./lib/skins.mjs";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport: {width: 1600, height: 950}, colorScheme: "light"});
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));

  const root = page.locator("html");
  const settings = page.locator("#xv-app-settings");
  const open = async () => {
    if (!await settings.isVisible()) await page.locator(".xv-look-toggle").click();
    await settings.waitFor();
  };
  const scene = page.locator('[data-panel-type="scene3d"]');
  const load = async (query = "") => {
    await page.goto(new URL("?sample=aeb&lang=zh" + query, base).href);
    await scene.locator("canvas").first().waitFor();
  };
  const stored = () => page.evaluate(() => localStorage.getItem("xv-skin"));
  const expectState = async (skin, theme) => {
    assert.equal(await root.getAttribute("data-skin"), skin);
    assert.equal(await root.getAttribute("data-theme"), theme);
    assert.equal(await stored(), skin);
  };
  const choose = async (skin, theme) => {
    await open();
    const radio = settings.locator(`[data-skin-option="${skin}"]`);
    await radio.click();
    assert.equal(await radio.getAttribute("aria-checked"), "true");
    await expectState(skin, theme);
  };

  await load();
  assert.equal(await root.getAttribute("data-skin"), "studio");
  assert.equal(await stored(), null);
  const panels = () => page.locator("[data-panel-id]").evaluateAll(els => els.map(el => el.dataset.panelId).sort());
  await page.locator('[data-panel-id="demoAssist"]').waitFor();
  const initial = await panels();
  assert.equal(initial.length, 5);
  await open();
  const choices = settings.getByRole("radio");
  assert.deepEqual(await choices.evaluateAll(els => els.map(el => el.dataset.skinOption)), skinIds);
  const languages = page.locator(".xv-appbar .xv-language-select");
  await page.setViewportSize({width: 390, height: 750});
  for (const [lang, cloud, paper] of [
    ["en", "Cloud", "Paper"], ["ja", "雲の島", "白紙"], ["fr", "Nuage", "Papier"],
    ["de", "Wolke", "Papier"], ["zh", "云屿", "素纸"],
  ]) {
    await page.locator(".xv-look-toggle").click();
    await settings.waitFor({state:"hidden"});
    await languages.selectOption(lang);
    await open();
    await settings.getByRole("radio", {name: cloud, exact: true}).waitFor();
    assert.deepEqual(await choices.allTextContents(), ["Studio", cloud, paper, "Cockpit"]);
    assert.ok(await choices.evaluateAll(els => els.every(el => {
      const r = el.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth + 1 && r.left >= 0 && r.right <= innerWidth;
    })), lang + " skin names must fit the settings menu");
    for (const width of [660,320,390]) {
      await page.setViewportSize({width,height:750});
      await page.waitForFunction(() => {
        const header = document.querySelector("header.xv-appbar");
        const rect = selector => header.querySelector(selector).getBoundingClientRect();
        const picker = rect(".xv-language-select");
        return header.scrollWidth <= header.clientWidth + 1 && document.querySelector("#xv-project-button").clientWidth >= 24 &&
          picker.width >= 24 && rect(".xv-theme-toggle").right <= picker.left && picker.right <= rect(".xv-version-button").left;
      });
    }
  }
  await page.setViewportSize({width: 1600, height: 950});
  await page.locator('[data-panel-id="demoAssist"]').waitFor();
  assert.deepEqual(await panels(), initial);
  await choose("paper", "light");
  await page.locator(".xv-look-toggle").click();
  await page.locator(".xv-theme-toggle").click();
  await expectState("paper", "dark");
  await page.reload();
  await scene.locator("canvas").first().waitFor();
  await expectState("paper", "dark");
  assert.deepEqual(await panels(), initial);
  await load("&skin=air");
  assert.equal(await root.getAttribute("data-skin"), "cloud");
  assert.equal(await stored(), "paper", "legacy links must not overwrite saved preferences");
  await page.evaluate(() => localStorage.setItem("xv-skin", "air"));
  await load();
  await expectState("cloud", "dark");
  console.log("PASS skin names, independent dark mode, layout retention and legacy Air migration");

  const accents = new Set();
  const radii = new Set();
  for (const skin of skinIds) {
    await load(`&skin=${skin}&theme=light`);
    assert.equal(await root.getAttribute("data-skin"), skin);
    assert.equal(await root.getAttribute("data-theme"), "light");
    const [accent, radius] = await root.evaluate(el => {
      const cs = getComputedStyle(el);
      return ["--xv-accent", "--xv-radius-md"].map(key => cs.getPropertyValue(key).trim());
    });
    assert.ok(accent && radius, skin);
    accents.add(accent);
    radii.add(radius);
  }
  assert.equal(accents.size, skinIds.length);
  assert.equal(radii.size, skinIds.length);
  console.log("PASS URL overrides and distinct skin tokens");

  await load();
  await expectState("cloud", "dark");
  await choose("cockpit", "dark");
  await page.reload();
  await scene.locator("canvas").first().waitFor();
  await expectState("cockpit", "dark");
  const before = await scene.count();
  if (!await page.locator("[data-panel-dock]").isVisible()) await page.locator('[data-window-switch="panels"]').click();
  await page.locator('[data-rail-type="scene3d"]').click();
  await scene.nth(before).locator("canvas").first().waitFor();
  assert.equal(await scene.count(), before + 1);
  for (const skin of ["studio", "cloud", "paper", "cloud"]) {
    await choose(skin, "dark");
    for (let i = 0; i <= before; i++) await scene.nth(i).locator("canvas").first().waitFor();
  }
  assert.deepEqual(errors, []);
  console.log("PASS repeated switches with multiple 3D panels");
} finally {
  await browser.close();
}
