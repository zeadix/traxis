// Use an intercepted official catalog. No credentials or third-party map requests.
import {chromium} from "playwright";
import {zipStore} from "../../../tools/xvext.mjs";
import {createHash, webcrypto} from "node:crypto";
import assert from "node:assert/strict";

const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:1536,height:950}});
page.setDefaultTimeout(12000);
const errors=[];
page.on("pageerror",e=>errors.push(e.message));
const name="traxis-map-google";
let version="1.0.0",corrupt=false,signed=false,invalidSignature=false;
const store="https://traxis.zeadix.com/plugins/";
const author="Example maps team";
const signingKey=await webcrypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
const publicKey=await webcrypto.subtle.exportKey("jwk",signingKey.publicKey);
const headers={"Access-Control-Allow-Origin":"*","Cross-Origin-Resource-Policy":"cross-origin"};
await page.route(store+"**",async route=>{
  const manifest={name,version,author,engines:">=3.0.0",displayName:"Google Maps",permissions:[],
    contributes:{mapProviders:[{id:"google",title:"Google Maps"}]}};
  const bytes=Buffer.from(zipStore([["manifest.json",Buffer.from(JSON.stringify(manifest))],["main.js",Buffer.from("// test")]]));
  const url="extensions/"+name+"-"+version+".xvext";
  const sha256=createHash("sha256").update(bytes).digest("hex");
  if(route.request().url()===store+"registry.json"){
    const data=new TextEncoder().encode(JSON.stringify(["traxis.xvext.publisher.v1",name,version,author,sha256]));
    const bytes=signed?await webcrypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},signingKey.privateKey,data):undefined;
    const signature=bytes?(invalidSignature?"a".repeat(86):Buffer.from(bytes).toString("base64url")):undefined;
    return route.fulfill({headers,json:{schema:1,extensions:[{name,version,author,title:"Google Maps",url,sha256,signature}]}});
  }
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
  await page.reload();
  await page.locator('[data-panel-type="raw"]').first().waitFor();
  await page.evaluate(()=>window.dispatchEvent(new Event("xv-plugin-settings")));
  const rollback = installed.locator('[data-ext-package-action="rollback"]');
  await rollback.waitFor();
  const decline = page.waitForEvent("dialog").then(dialog=>dialog.dismiss());
  await rollback.click();
  await decline;
  await page.locator('[data-ext-package-notice="error"]').waitFor();
  assert.match(await installed.innerText(),/1\.1\.0/);
  await page.context().setOffline(true);
  const accept = page.waitForEvent("dialog").then(dialog=>dialog.accept());
  await rollback.click();
  await accept;
  await rollback.waitFor({state:"detached"});
  assert.match(await installed.innerText(),/1\.0\.0/);
  await page.context().setOffline(false);
  await page.reload();
  await update.waitFor({state:"attached"});
  await update.click();
  await installed.waitFor();
  assert.match(await installed.innerText(),/1\.0\.0/);
  await page.getByText("Publisher signatures",{exact:true}).click();
  await page.getByRole("textbox",{name:"Trusted public key JSON"}).fill(JSON.stringify({
    name,author,registry:store+"registry.json",key:publicKey,
  }));
  const pin=page.waitForEvent("dialog").then(dialog=>dialog.accept());
  await page.getByRole("button",{name:"Review and trust key"}).click();
  await pin;
  await page.getByRole("button",{name:"Remove trust"}).waitFor();
  await install.click();
  assert.match(await page.locator('[data-ext-package-notice="error"]').innerText(),/trusted public key/i);
  signed=true;
  invalidSignature=true;
  await page.locator('[data-ext-package="registry-refresh"]').click();
  await install.click();
  assert.match(await page.locator('[data-ext-package-notice="error"]').innerText(),/signature.*invalid/i);
  invalidSignature=false;
  await page.locator('[data-ext-package="registry-refresh"]').click();
  await install.click();
  await installed.locator("[data-ext-publisher-verified]").waitFor();
  assert.match(await installed.innerText(),/1\.1\.0/);
  assert.deepEqual(errors,[]);
  console.log("OK catalog, startup update, corrupt package rejection, offline rollback and pinned publisher verification");
} finally {await browser.close();}
