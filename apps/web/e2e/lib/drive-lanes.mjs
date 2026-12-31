// The transport appears before the lazy scene module. Wait for the actual
// topic, then for the synthetic drive's four polylines to replace the objects.
export async function selectDriveLanes(page) {
  const scene = page.locator('[data-panel-type="scene3d"]');
  const channels = scene.locator('select[data-scene-channel]');
  const lanes = channels.locator('option[data-topic="/map/lane_lines"]');
  await lanes.waitFor({ state: "attached", timeout: 15000 });
  await channels.selectOption(await lanes.getAttribute("value"));
  await scene.locator('[data-scene-stats*="线 4(244)"] canvas.xv-scene-canvas').waitFor({timeout: 10000});
}
