/**
 * Run after cargo build --release -p xv-cli with Python mcap, numpy and protobuf
 * installed. Add --gpu on a machine with a Linux Vulkan driver.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { recordAdapters } from "../e2e/lib/native-gpu.mjs";
import { servePack, withRecording } from "./synthetic-playback.mjs";

const pointCount=Number(process.env.XV_CLOUD_POINTS??120000);
assert.ok(Number.isInteger(pointCount)&&pointCount>=100000&&pointCount<=1000000);
await withRecording(({root,temp}) => {
  const source = path.join(temp,"synthetic.mcap");
  const folder = path.join(temp,"cloud");
  const cli = process.env.TRAXIS_CLI ?? path.join(root,"target/release/xvdata");
  execFileSync(process.env.PYTHON ?? "python3", ["-B", "apps/web/scripts/generate-cloud-smoke.py", source, String(pointCount)], {cwd:root});
  execFileSync(cli, ["convert", source, "-o", folder], {cwd:root});
  return folder;
}, async (browser, origin, folder) => {
  const page = await browser.newPage({viewport:{width:1280,height:800}});
  const source = "/synthetic-cloud";
  const errors = [], reads = [];
  page.on("pageerror", error => errors.push(error.message));
  await servePack(page, origin, source, folder, reads);
  await page.addInitScript(recordAdapters);
  await page.addInitScript(() => {
    const probe = window.cloudProbe = {inputs:[], vertices:[], firstZ:[], terminated:0, rpcMs:[]};
    let start;
    window.Worker = class extends Worker {
      constructor(url, options) {
        super(url, options);
        if (!String(url).includes("cloudDecode.worker")) return;
        const post = this.postMessage.bind(this);
        this.postMessage = (job, transfer) => {
          const data = job.message.data;
          const bytes = data instanceof Uint8Array ? data.byteLength : -1;
          start=performance.now();
          post(job, transfer);
          probe.inputs.push({bytes, detached:data.byteLength===0});
        };
        this.addEventListener("message", ({data}) => {
          probe.rpcMs.push(+(performance.now()-start).toFixed(2));
          probe.vertices.push(data.points.vertexCount);
          probe.firstZ.push(data.points.vertexData[2]);
        });
        const stop = this.terminate.bind(this);
        this.terminate = () => { probe.terminated++; stop(); };
      }
    };
  });
  const layout = {
    version:2,
    outerWindows:{workspace:{id:"workspace",title:"view.workspace"}, timeline:{id:"timeline",title:"view.timeline"}},
    outerTree:{type:"split",direction:"column",children:["workspace","timeline"],splitPercentages:[85,15]},
    inner:{version:1,windows:{cloud:{id:"cloud",type:"scene3d",bindId:1,settings:{sceneChannels:[1]}}},tree:"cloud"},
  };
  try {
    const params = new URLSearchParams({lang:"en",pkg:source,layout:Buffer.from(JSON.stringify(layout)).toString("base64url")});
    await page.goto(origin+"/?"+params,{waitUntil:"domcontentloaded"});
    await page.waitForFunction(count => Number(document.querySelector("[data-scene-points]")?.dataset.scenePoints)===count,pointCount);
    await page.locator(".xv-player__btn--primary").click();
    await page.waitForFunction(() => window.cloudProbe.vertices.length>=4 &&
      Number(document.querySelector("[data-scene-points]")?.dataset.mediaContentFrames)>=4);
    await page.locator(".xv-player__btn--primary").click();
    await page.waitForFunction(() => window.cloudProbe.terminated>=1);
    const state = await page.evaluate(() => {
      const scene = document.querySelector("[data-scene-points]").dataset;
      return {...window.cloudProbe, backend:scene.sceneBackend, software:scene.mediaSoftware,
        updates:scene.mediaContentFrames, adapters:window.graphicsAdapters};
    });
    assert.ok(reads.length>0 && state.inputs.length>=4);
    assert.ok(state.inputs.every(scan => scan.bytes===pointCount*16 && scan.detached));
    assert.ok(state.vertices.every(count => count===pointCount));
    assert.ok(new Set(state.firstZ).size>=2);
    assert.deepEqual(errors, []);
    console.log("OK non-ROS point cloud", JSON.stringify(state));
  } catch (error) {
    console.error(errors, reads, await page.evaluate(()=>window.cloudProbe),
      (await page.locator("body").innerText()).slice(0,750));
    throw error;
  } finally { await page.close(); }
});
