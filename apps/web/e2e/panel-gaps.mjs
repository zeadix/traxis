import assert from "node:assert/strict";
import { chromium } from "playwright";
import { panelHost } from "./lib/panel-host.mjs";

const browser = await chromium.launch();
const page = await browser.newPage();
page.setDefaultTimeout(6000);
const errors = [];
page.on("pageerror", e => errors.push(e.message));
try {
  await panelHost(page);
  await page.evaluate(async () => {
    const { h, host, root, base64 } = window.fixture;
    const { ImagePanel } = await import("/src/ImagePanel.tsx");
    const { RawPanel } = await import("/src/RawPanel.tsx");
    const { AudioPanel } = await import("/src/AudioPanel.tsx");
    const channels = [{id:1, topic:"/front/image/compressed", encoding:"cdr", schemaName:"sensor_msgs/CompressedImage"}];
    const ds = {
      baseUrl: "mem:test",
      latest_log_time: (_, ns) => ns,
      raw_message(_, t) {
        if (t % 2) throw Error("No message at this timestamp " + "x".repeat(100));
        return JSON.stringify({t, channel:1, seq:t, topic:channels[0].topic, size:base64.length, base64});
      },
      image_message(id, t) {
        return JSON.stringify({...JSON.parse(this.raw_message(id,t)), format:"png", frameId:"front"});
      },
    };
    window.draw = (type, timeNs) => {
      host.dataset.panelType = type;
      root.render(h({image:ImagePanel, raw:RawPanel, audio:AudioPanel}[type], {ds, channels, channelId:1, timeNs}));
    };
    window.controls = () => [...host.querySelectorAll("button.xv-btn")];
    window.bounds = () => window.controls().map(b => {
      const {x,y,width,height}=b.getBoundingClientRect();
      return [x,y,width,height];
    });
  });
  for (const type of ["image","raw"]) {
    await page.evaluate(type => window.draw(type, 0),type);
    const content = page.locator('#panel-fixture[data-panel-type="'+type+'"] '+(type==="image"?"img":"pre"));
    await content.waitFor();
    const before = await page.evaluate(() => {
      window.original = window.controls();
      return window.bounds();
    });
    assert.ok(before.length >= (type==="image"?2:1));
    for (let i=1; i<=6; i++) {
      await page.evaluate(args => window.draw(...args),[type,i]);
      await content.waitFor({state:i%2?"detached":"visible"});
      if (i===1) await page.locator('#panel-fixture[data-panel-type="'+type+'"] [role=status]').filter({hasText:"No message"}).waitFor();
      assert.deepEqual(await page.evaluate(() => window.bounds()),before);
      assert.ok(await page.evaluate(() => window.original.every((b,i) => b === window.controls()[i])));
      assert.equal(await page.evaluate(() => window.original[0].disabled),!!(i%2));
      if (type==="image") assert.equal(await page.evaluate(() => window.original[1].disabled),!!(i%2));
    }
  }
  await page.evaluate(() => window.draw("audio",1));
  await page.locator("#panel-fixture .xv-audio input[type=range]:disabled").waitFor();
  await page.evaluate(() => window.fixture.root.unmount());
  assert.deepEqual(errors,[]);
  console.log("OK panel controls retain identity and geometry during data gaps");
} finally {
  await browser.close();
}
