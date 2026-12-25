/** Reach the existing top bar or a mounted panel from a fresh profile with no source link. */
export async function dismissLaunch(page) {
  await page.locator("dialog[data-launch=gallery]").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("dialog[data-launch]").waitFor({state:"hidden"});
}
