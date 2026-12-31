// The transport appears before the lazy scene module. Wait for the actual
// topic, then for the synthetic drive's four polylines to replace the objects.
export async function selectDriveLanes(page) {
  const scene = page.locator('[data-panel-type="scene3d"]');
  const channels = scene.locator('select[data-scene-channel]');
  const lanes = channels.locator('option[data-topic="/map/lane_lines"]');
  await lanes.waitFor({ state: "attached", timeout: 15000 });
  await channels.selectOption(await lanes.getAttribute("value"));
  // Scene statistics can arrive before GPU initialization. A fallback replaces
  // the canvas, so look up the current renderer on every animation frame.
  await page.waitForFunction(() => {
    const host = document.querySelector('[data-panel-type="scene3d"] [data-scene-backend]');
    const canvas = host?.querySelector("canvas.xv-scene-canvas");
    return host?.dataset.sceneStats?.includes("线 4(244)") && host.dataset.sceneBackend &&
      Number(host.dataset.mediaFrames) > 0 && canvas?.clientWidth > 0 && canvas.clientHeight > 0;
  }, null, {timeout: 30000});
}
