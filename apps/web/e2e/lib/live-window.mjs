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
