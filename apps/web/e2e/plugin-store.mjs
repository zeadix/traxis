// Use an intercepted official catalog. No credentials or third-party map requests.
import {chromium} from "playwright";
import {zipStore} from "../../../tools/xvext.mjs";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";

const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:1536,height:950}});
page.setDefaultTimeout(12000);
const errors=[];
page.on("pageerror",e=>errors.push(e.message));
const name="traxis-map-google";
let version="1.0.0",corrupt=false;
const store="https://traxis.zeadix.com/plugins/";
const headers={"Access-Control-Allow-Origin":"*","Cross-Origin-Resource-Policy":"cross-origin"};
await page.route(store+"**",route=>{
  const manifest={name,version,engines:">=3.0.0",displayName:"Google Maps",permissions:[],
    contributes:{mapProviders:[{id:"google",title:"Google Maps"}]}};
  const bytes=Buffer.from(zipStore([["manifest.json",Buffer.from(JSON.stringify(manifest))],["main.js",Buffer.from("// test")]]));
  const url="extensions/"+name+"-"+version+".xvext";
  const sha256=createHash("sha256").update(bytes).digest("hex");
  if(route.request().url()===store+"registry.json")
    return route.fulfill({headers,json:{schema:1,extensions:[{name,version,title:"Google Maps",url,sha256}]}});
  assert.equal(route.request().url(),store+url);
  return route.fulfill({headers,body:corrupt?Buffer.from("invalid"):bytes});
});
try{
  await page.goto((process.env.APP_URL||"http://localhost:5183")+"/?pkg=/samples/drive&lang=en");
  await page.locator('[data-panel-type="raw"]').first().waitFor();
  await page.evaluate(()=>window.dispatchEvent(new Event("xv-plugin-settings")));
  const install=page.locator('[data-ext-package-install="'+name+'"]');
  const update=page.locator('[data-plugin-updates]');
  const installed=page.locator('[data-ext-installed="'+name+'"]');
  await install.click();
  await installed.waitFor();
  assert.match(await installed.innerText(),/1\.0\.0/);
  version="1.1.0";
  await page.reload();
  await update.waitFor({state:"attached"});
  await update.click();
  await install.waitFor();
  assert.match(await install.innerText(),/update/i);
  corrupt=true;
  await install.click();
  await page.locator('[data-ext-package-notice="error"]').waitFor();
  assert.match(await installed.innerText(),/1\.0\.0/);
  corrupt=false;
  await install.click();
  await update.waitFor({state:"detached"});
  assert.match(await installed.innerText(),/1\.1\.0/);
  assert.deepEqual(errors,[]);
  console.log("OK catalog, install, startup update notice, corrupt package rejection and retry");
} finally {await browser.close();}
