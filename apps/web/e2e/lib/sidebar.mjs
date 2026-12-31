// The rail toggles the current window. Check the active tab before clicking
// so that a saved workspace or a freshly opened example stays usable.
export async function showSidebar(page, id) {
  const toggle = page.locator(`[data-window-switch="${id}"]`);
  if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
  await page.locator(id === "panels" ? "[data-panel-dock]" : "[data-demo-dock]").waitFor();
}
