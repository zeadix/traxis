/** The gallery, empty workspace and local server guide have separate jobs. */
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.XV_BASE ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  // A missing optional chunk must never unmount the main workspace.
  const offline = await browser.newPage();
  try {
    offline.setDefaultTimeout(12000);
    const chunk = /\/QuickStart(?:-[^/]+\.js|\.tsx)(?:\?.*)?$/;
    await offline.route(chunk, route => route.abort());
    await offline.goto(`${base}/?lang=en`);
    await offline.locator("dialog[data-launch]").waitFor();
    await offline.keyboard.press("Escape");
    const blank = offline.locator(".xv-blank-workspace");
    await blank.waitFor();
    const menu = offline.locator(".xv-shell-menus");
    await menu.getByRole("button",{name:"Tools",exact:true}).click();
    await menu.getByRole("button",{name:"Serve an XVP package locally"}).click();
    const failure = offline.locator(".xv-panel-placeholder[role=alert]");
    await failure.getByRole("button",{name:"Retry"}).waitFor();
    await failure.getByRole("button",{name:"Close"}).click();
    await failure.waitFor({state:"detached"});
    await menu.getByRole("button",{name:"Tools",exact:true}).click();
    await menu.getByRole("button",{name:"Serve an XVP package locally"}).click();
    await failure.waitFor();
    await offline.unroute(chunk);
    await failure.getByRole("button",{name:"Retry"}).click();
    const guide = offline.locator("dialog[data-xv-quickstart]");
    await guide.waitFor();
    await offline.keyboard.press("Escape");
    await guide.waitFor({state:"detached"});
    await blank.getByRole("button",{name:"Browse examples"}).click();
    await offline.locator("dialog[data-launch]").waitFor();
  } finally { await offline.close(); }

  for (const lang of ["zh", "en"]) {
    const zh = lang === "zh";
    const ctx = await browser.newContext({viewport: zh ? {width:1380,height:860} : {width:840,height:650}});
    try {
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      page.setDefaultTimeout(12000);
      await page.goto(`${base}/?lang=${lang}&theme=${zh ? "light" : "dark"}`);
      const gallery = page.locator("dialog[data-launch]");
      const blank = page.locator(".xv-blank-workspace");
      const guide = page.locator("dialog[data-xv-quickstart]");
      await gallery.locator(".xv-launch-caption").first().waitFor();
      const captions = await gallery.locator(".xv-launch-caption").evaluateAll(nodes => nodes.map(node =>
        [node.querySelector("b")?.textContent, node.querySelector("small")?.textContent]));
      assert.ok(captions.length >= 4 && captions.every(pair => pair.every(Boolean)));
      assert.doesNotMatch(JSON.stringify(captions), /真实录制|真实行车|real (drive|recording)/i);
      await page.keyboard.press("Escape");
      await blank.waitFor();
      assert.equal(await blank.locator("button").count(), 4);
      assert.equal(await page.locator(".xv-welcome,.xv-samples,.xv-quickstart,[data-launch]").count(),0);
      if (!zh) assert.doesNotMatch(await blank.innerText(), /[\u4e00-\u9fff]/);
      const action = name => blank.getByRole("button", {name, exact:true});
      await Promise.all([page.waitForEvent("filechooser"), action(zh ? "打开文件" : "Open file").click()]);
      await action(zh ? "连接数据源" : "Connect source").click();
      await page.waitForFunction(() => document.activeElement?.matches(".xv-header__source") &&
        document.activeElement.value.startsWith("ws:"));
      await page.keyboard.press("Escape");
      await action(zh ? "浏览示例" : "Browse examples").click();
      await gallery.waitFor();
      await page.keyboard.press("Escape");
      const openGuide = async () => {
        const menus = page.locator(".xv-shell-menus");
        await menus.getByRole("button",{name:zh ? "工具" : "Tools",exact:true}).click();
        await menus.getByRole("button",{name:zh ? "通过本地服务打开 XVP" : "Serve an XVP package locally"}).click();
        await guide.waitFor();
      };
      await openGuide();
      assert.equal(await guide.locator(".xv-qs-steps > li").count(),3);
      const commands = await guide.locator("code").allTextContents();
      assert.match(commands[0], /^xvdata convert <.+> -o <.+> --video$/);
      assert.match(commands[1], /^xvdata serve <.+> --port 8080$/);
      assert.match(commands[2], /^xvdata convert-batch <.+> -o <.+> --video$/);
      assert.ok(await guide.locator("[data-xv-qs-open]").isEnabled());
      if (!zh) assert.doesNotMatch(await guide.innerText(), /[\u4e00-\u9fff]/);
      // Keep the test clipboard inside this page.
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
        configurable:true, value:{writeText:async text => { window.clip = text; }},
      }));
      await guide.locator(".xv-qs-command button").nth(1).click();
      assert.equal(await page.evaluate(() => window.clip),commands[1]);
      await guide.getByRole("status").waitFor();
      await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error("denied"); }; });
      await guide.locator(".xv-qs-command button").first().click();
      await guide.getByRole("status").filter({hasText:"Ctrl+C"}).waitFor();
      await page.keyboard.press("Escape");
      await guide.waitFor({state:"detached"});
      await openGuide();
      await page.route("http://localhost:8080/**", route => route.abort());
      const expected = zh ? "http://localhost:8080" : "http://localhost:8080/demo";
      const attempted = page.waitForRequest(r => r.url().startsWith(expected + "/"));
      if (zh) await guide.locator("[data-xv-qs-open]").click();
      else {
        await guide.locator("input").fill("/demo/");
        await page.keyboard.press("Enter");
      }
      await attempted;
      await page.locator(".xv-neterror").waitFor();
      await blank.waitFor();
      assert.equal(await guide.count(),0);
      assert.equal(await page.locator(".xv-header__source").inputValue(), expected);
      assert.deepEqual(errors,[]);
      console.log("OK",lang,"gallery, empty workspace, file picker, live source, help, copy and error recovery");
    } finally { await ctx.close(); }
  }
} finally { await browser.close(); }
