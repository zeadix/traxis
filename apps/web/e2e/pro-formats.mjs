import assert from "node:assert/strict";
import { chromium } from "playwright";
import { dismissLaunch } from "./lib/launch.mjs";

function sentence(payload) {
  const sum = [...payload].reduce((n,c)=>n^c.charCodeAt(0),0);
  return "$"+payload+"*"+sum.toString(16).padStart(2,"0");
}

function packet(us,id,data,extra) {
  const time=Buffer.alloc(8);
  time.writeBigUInt64BE(us);
  const payload=[data.length,1,2,1,id,...data];
  let crc=0xffff;
  for(const b of [...payload,extra]){
    crc^=b;
    for(let i=0;i<8;i++)crc=(crc>>1)^((crc&1)?0x8408:0);
  }
  return [...time,254,...payload,crc&255,crc>>8];
}

function flight(us,north){
  const attitude=Buffer.alloc(28),position=Buffer.alloc(28);
  attitude.writeFloatLE(Math.PI/2,12);
  position.writeFloatLE(north,4);
  position.writeFloatLE(12,8);
  position.writeFloatLE(-5,12);
  return [...packet(us,0,[0,0,0,0,2,12,128,4,3],50),...packet(us,30,attitude,39),...packet(us,32,position,185)];
}

const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:1400,height:900}});
const errors=[];
page.on("pageerror",e=>errors.push(e.message));
page.setDefaultTimeout(15000);
try {
  await page.addInitScript(()=>{
    const request=window.fetch.bind(window);
    window.fetch=(resource,options)=>{
      const url=resource instanceof Request?resource.url:String(resource);
      if(url.startsWith("mem:local/protocol/"))window.invalidLogRequest=true;
      return request(resource,options);
    };
    const stats=window.protocolJobs={started:0,stopped:0};
    window.Worker=class extends Worker {
      constructor(url,options) {
        super(url,options);
        let active=false;
        this.postMessage=(...args)=>{
          const file=args[0]?.file;
          if (file?.name?.startsWith("fixture-")) {
            stats.started++;
            active=true;
            // Stall one read so the cancel button can be exercised reliably.
            if (file.name==="fixture-slow.nmea") return;
          }
          super.postMessage(...args);
        };
        this.terminate=()=>{
          if (active) stats.stopped++;
          super.terminate();
        };
      }
    };
  });
  await page.goto((process.env.XV_BASE??"http://localhost:5183")+"/?lang=en");
  await dismissLaunch(page);
  const input=page.locator(".xv-recording-tools input[type=file]");
  const file=(name,data)=>({name:"fixture-"+name,mimeType:"application/octet-stream",buffer:Buffer.from(data)});
  const waitTopic=topic=>page.waitForFunction(topic=>window.__xvPkg?.channelIdOf?.(topic)!=null,topic);
  const latest=(topic,t)=>page.evaluate(([topic,t])=>{
    const pkg=window.__xvPkg;
    return pkg.decodedAt(pkg.channelIdOf(topic),t);
  },[topic,t]);
  await input.setInputFiles(file("aircraft.tlog",[...flight(1000000n,3),...flight(2000000n,7)]));
  const beat="/sys_2/mavlink/HEARTBEAT";
  await waitTopic(beat);
  assert.equal((await latest(beat,0)).armed,true);
  await page.locator('[data-device-suggestion="quad-flight"]').waitFor();
  await page.locator('[data-device-apply]').click();
  await page.locator('[data-world="air"]').waitFor();
  await page.waitForFunction(()=>window.__xvCam?.target?.[0]===12 && window.__xvCam.target[2]===5);
  assert.equal(await page.evaluate(()=>window.__xvScene.meshes.cone.opaque.count),1);
  assert.doesNotMatch(await page.locator("[data-device-scene]").innerText(),/Simulation|missing/i);
  const dpt=sentence("SDDPT,15.2,0.0,");
  const second=sentence("SDDPT,12.3,0.0,");
  const topic="/vessel/nmea/SDDPT";
  await input.setInputFiles(file("boat.nmea","1700000000.000000001 "+dpt+"\n1700000001.000000001 "+second));
  await waitTopic(topic);
  assert.equal((await latest(topic,0)).source_ns,"1700000000000000001");
  assert.equal((await latest(topic,999999999)).depth_m,15.2);
  assert.equal((await latest(topic,1e9)).depth_m,12.3);
  await page.locator('[data-device-suggestion="usv"] [data-device-apply]').click();
  const depth=page.locator('[data-pro-kind="M4"][data-pro-device="/vessel"]');
  await depth.locator("canvas").press("ArrowRight");
  await page.locator('[data-pro-kind="M4"][data-pro-t="0.1"]').waitFor();
  await depth.getByRole("button",{name:/Shallowest.*0\.00 s/}).click();
  await page.locator('[data-pro-kind="M4"][data-pro-t="0"]').waitFor();

  await input.setInputFiles(file("slow.nmea",second));
  await page.waitForFunction(()=>window.protocolJobs.started===3);
  await page.locator(".xv-file-progress button").click();
  await page.waitForFunction(()=>window.protocolJobs.stopped===3);
  await page.locator(".xv-file-progress").waitFor({state:"hidden"});

  const dbc='BO_ 291 Status: 2 ECU\n SG_ rpm : 0|16@1+ (1,0) [0|65535] "rpm" Receiver';
  await input.setInputFiles([file("engine.dbc",dbc),file("can.log","(10.1) can0 123#0102\n(12.1) can0 123#0101")]);
  const rpm="/can0/dbc/Status_291";
  await waitTopic(rpm);
  assert.equal((await latest(rpm,0)).signals.rpm,513);
  assert.equal((await latest(rpm,2e9)).signals.rpm,257);
  await input.setInputFiles(file("invalid.ais","!AIVDM,1,1,,A,broken,0*zz"));
  await page.getByText(/No valid frames/).first().waitFor();
  await input.setInputFiles(file("untimed.nmea",dpt+"\n"+second));
  await waitTopic(topic);
  await page.locator(".xv-status").getByText(/Record order/).waitFor();
  assert.equal((await latest(topic,1e8)).depth_m,12.3);
  assert.deepEqual(await page.evaluate(()=>window.protocolJobs),{started:6,stopped:6});
  assert.deepEqual(errors,[]);
  assert.equal(await page.evaluate(()=>!!window.invalidLogRequest),false);
  console.log("OK protocol recording import, recommendation, timeline, DBC, cancel, error and cleanup");
} catch(e) {
  console.error(errors, (await page.locator("body").innerText()).slice(0,1000));
  throw e;
} finally {
  await browser.close();
}
