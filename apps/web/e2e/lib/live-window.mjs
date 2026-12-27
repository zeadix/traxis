import { fork } from "node:child_process";

// Parallel shards must never borrow a sibling's mock connection. Wait for the
// kernel-assigned loopback port instead of assuming the process is ready.
export async function startFoxgloveMock() {
  const child = fork(new URL("../mock-foxglove.mjs", import.meta.url), [], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  try {
    const port = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error("Mock bridge did not start")), 15000);
      child.once("error", reject);
      child.once("exit", () => { clearTimeout(timeout); reject(Error("Mock bridge exited")); });
      child.once("message", port => { clearTimeout(timeout); resolve(port); });
    });
    return {port, kill: () => child.kill()};
  } catch (error) {
    child.kill();
    throw error;
  }
}

/** Enter through the real Tools menu. All sockets terminate at local mocks. */
export async function connectMock(page, protocol, port) {
  await page.locator('[data-shell-menu="工具"]').click();
  await page.locator('[data-menu-window="live"]').click();
  const live = page.locator('[data-panel-key="live"]');
  await live.locator("select").first().selectOption(protocol);
  await live.locator('input[placeholder^="ws://"]').fill("ws://127.0.0.1:" + port);
  await live.getByRole("button", {name:"连接", exact:true}).click();
  return live;
}

export async function addLivePanel(page, type) {
  const dock = page.locator("[data-panel-dock]");
  if (!await dock.isVisible()) await page.locator('[data-window-switch="panels"]').click();
  await dock.locator('[data-rail-type="' + type + '"]').click();
}
