// Check real geometry, including narrow dock tiles and active controls.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({locale: "zh-CN",deviceScaleFactor:1.25});
  const errors = [];
  page.setDefaultTimeout(12000);
  page.on("pageerror", e => errors.push(e.message));
  const tile = page.locator('[data-panel-key="timeline"]');
  const center = tile.locator(".xv-player__center");
  const primary = tile.locator(".xv-player__btn--primary");
  const readout = tile.locator(".xv-player__time");
  const check = async () => {
    await primary.waitFor();
    const issues = await tile.evaluate(async tile => {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const problems = [];
      const rect = tile.getBoundingClientRect();
      const toolbar = tile.querySelector(".mosaic-window-toolbar").getBoundingClientRect();
      for (const selector of [".xv-player__center", ".xv-player__btn--primary"]) {
        const b = tile.querySelector(selector).getBoundingClientRect();
        if (Math.abs(b.left + b.width/2 - (rect.left + rect.width/2)) > 1) problems.push("off-center " + selector);
        if (rect.width >= 940 && (b.top < toolbar.top || b.bottom > toolbar.bottom)) problems.push("outside title " + selector);
        if (rect.width < 940 && b.top < toolbar.bottom) problems.push("overlaps title " + selector);
      }
      for (const el of tile.querySelectorAll(".xv-transport-bar :is(button,select),.mosaic-window-toolbar button,.mosaic-window-title")) {
        const b = el.getBoundingClientRect();
        if (!b.width || !b.height) continue;
        const hit = document.elementFromPoint(b.left + b.width/2, b.top + b.height/2);
        if (!el.contains(hit)) problems.push("obstructed " + el.className + " by " + hit?.outerHTML.slice(0,86));
        if (b.left < rect.left - 1 || b.right > rect.right + 1 || b.bottom > rect.bottom + 1) problems.push("clipped " + el.className);
      }
      return problems;
    });
    assert.deepEqual(issues, [], JSON.stringify(page.viewportSize()) + " " + issues.join(", "));
  };
  for (const [skin, theme, lang] of [["studio","dark","en"],["cloud","light","zh"],["paper","dark","zh"],["cockpit","light","en"]]) {
    await page.goto(new URL("?sample=aeb&skin=" + skin + "&theme=" + theme + "&lang=" + lang, base).href);
    for (const width of [1600,1280,1024,960,740,390,320]) {
      await page.setViewportSize({width, height:800});
      await check();
    }
    assert.equal(await center.locator("button").count(), 3);
    const step = center.locator("button");
    assert.equal(await readout.textContent(),"19.60s");
    const digit = await readout.evaluateHandle(el => el.firstChild);
    await step.last().click();
    await readout.filter({hasText:"19.70s"}).waitFor();
    assert.ok(await readout.evaluate((el,node)=>el.firstChild === node, digit));
    await digit.dispose();
    // Compare a partial step with a clean redraw at fractional device scale.
    // The paused clock must not force layout or repaint every animation frame.
    const checkTrack = async () => tile.locator("canvas.xv-timeline").evaluate(async canvas => {
      const next = () => new Promise(r=>requestAnimationFrame(r));
      await next();
      await next();
      const before = canvas.toDataURL();
      const ctx = canvas.getContext("2d");
      let writes = 0, paints = 0, reads = 0;
      const clear = ctx.clearRect;
      ctx.clearRect = function (...args) { paints++; return clear.apply(this,args); };
      const width = Object.getOwnPropertyDescriptor(Element.prototype,"clientWidth").get;
      Object.defineProperty(canvas,"clientWidth",{configurable:true,get(){reads++;return width.call(this);}});
      const watcher = new MutationObserver(changes => writes += changes.length);
      watcher.observe(canvas,{attributes:true,attributeFilter:["width","height"]});
      try {
        for (let i=0;i<5;i++) await next();
        const idle = {writes,reads,paints};
        canvas.dispatchEvent(new Event("contextrestored"));
        await next();
        await next();
        return {...idle, restored: paints > idle.paints && canvas.toDataURL()===before};
      } finally {
        watcher.disconnect();
        delete canvas.clientWidth;
        delete ctx.clearRect;
      }
    });
    const forward = await checkTrack();
    assert.equal(forward.writes,0);
    assert.equal(forward.reads,0);
    // Sparse sources can refresh buffered ranges once per second.
    assert.ok(forward.paints <= 1, JSON.stringify(forward));
    assert.ok(forward.restored);
    await step.first().click();
    await readout.filter({hasText:"19.60s"}).waitFor();
    assert.ok((await checkTrack()).restored);
    await tile.locator(".xv-compact-speed").selectOption("2");
    await tile.locator(".xv-transport-more").click();
    await tile.locator("button[aria-pressed]").first().waitFor();
    await check();
    await tile.locator(".xv-transport-more").click();
    await page.setViewportSize({width:1366,height:800});
    await check();
    const background = () => tile.locator("canvas.xv-timeline").evaluate(async canvas => {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (canvas.width !== Math.floor(canvas.clientWidth * devicePixelRatio) ||
          canvas.height !== Math.floor(canvas.clientHeight * devicePixelRatio)) throw Error("Stale timeline dimensions");
      return Array.from(canvas.getContext("2d").getImageData(1,0,1,1).data);
    });
    const color = await background();
    await page.locator(".xv-appbar .xv-theme-toggle").click();
    assert.notDeepEqual(await background(),color);
    await page.locator(".xv-appbar .xv-theme-toggle").click();
    assert.deepEqual(await background(),color);
    await tile.locator(".xv-seg__item--on").filter({hasText:"2×"}).waitFor();
    await primary.click();
    await page.waitForFunction(() => parseFloat(document.querySelector(".xv-player__time").textContent)>19.8);
    await primary.click();
    await check();
    console.log("PASS centered playback, step, speed, narrow controls", skin, theme, lang);
  }
  const mark = tile.locator(".xv-transport-mark");
  await mark.click();
  assert.ok(await mark.isDisabled());
  await center.locator("button").last().click();
  assert.ok(await mark.isEnabled());
  await check();
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
}
