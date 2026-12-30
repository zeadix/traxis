import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mapRecording } from "./lib/map-recording.mjs";

const url = new URL("?pkg=/samples/drive&lang=en", process.env.APP_URL ?? "http://localhost:5183");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  await page.goto(url.href);
  await page.locator("#xv-open-menu").click();
  await page.locator("[data-open-compare]").click();
  await page.locator('input[accept=".mcap"]').setInputFiles({
    name: "survey.mcap", mimeType: "application/octet-stream", buffer: mapRecording(),
  });
  await page.locator("select").filter({ has: page.locator("option", { hasText: "survey.mcap" }) }).waitFor();
  await page.keyboard.press("Escape");
  if (!await page.locator("[data-panel-dock]").isVisible()) await page.locator('[data-window-switch="panels"]').click();
  await page.locator('[data-panel-tool="compare"]').click();
  const tile = page.locator(".mosaic-tile").filter({ has: page.locator("[data-compare-offset]") });
  await tile.locator("select").nth(0).selectOption("/vehicle/state");
  await tile.locator("select").nth(1).selectOption("speed_kph");
  await tile.getByLabel("Bind B separately").check();
  await tile.getByLabel("Source B topic").selectOption("/navigation/fused");
  const fieldB = tile.getByLabel("Source B field");
  if (await fieldB.evaluate(el => el.tagName === "SELECT")) await fieldB.selectOption("position.latitude");
  else {
    await fieldB.fill(" position.latitude ");
    await fieldB.press("Enter");
  }
  assert.equal((await fieldB.inputValue()).trim(), "position.latitude");
  await tile.getByRole("button", { name: /Align start/ }).click();
  await tile.getByText(/survey\.mcap: [1-9]\d* pts/).waitFor();
  console.log("OK local MCAP compared alongside XVP using independent topic and field bindings");
} finally {
  await browser.close();
}
