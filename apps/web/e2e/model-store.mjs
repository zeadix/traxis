// Exercise the installed desktop UI with local model fixtures and an intercepted
// catalog only. No cloud data, credentials, scripts or external model assets.
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { modelPackages } from "../../../registry/models.mjs";
import { zipStore,sha256Hex } from "../../../tools/xvext.mjs";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport:{width:1440,height:920} });
page.setDefaultTimeout(15000);
const base = process.env.APP_URL ?? "http://localhost:5183";
const portal = "https://traxis.zeadix.com/plugins/";
const headers = {"Access-Control-Allow-Origin":"*", "Cross-Origin-Resource-Policy":"cross-origin"};
const name = "traxis-model-aircraft";
const data = JSON.parse(readFileSync(new URL("../public/registry/registry.json",import.meta.url)));
const entry = data.extensions.find(e=>e.name===name);
const pkg = modelPackages().find(e=>e.manifest.name===name);
const errors = [];
page.on("pageerror",e=>errors.push(e.message));
let offline=false, legacyCatalog=false, script=false, version=entry.version;
let requested=0;
const hidden=data.extensions.find(e=>e.models && e.name!==name).name;
let partial=false;
await page.route(portal+"**",async route=>{
  if (offline) return route.abort();
  const manifest = {...pkg.manifest,version};
  const bytes = version===entry.version ? pkg.bytes :
    zipStore([["manifest.json",Buffer.from(JSON.stringify(manifest))],["main.js",Buffer.from(script?"// not a model":"")]]);
  const url="extensions/"+name+"-"+version+".xvext";
  if (route.request().url()===portal+"registry.json") {
    if (partial) return route.fulfill({headers,json:{schema:1,withdrawn:[hidden],
      extensions:data.extensions.filter(e=>e.name!==name && e.name!==hidden)}});
    if (legacyCatalog) return route.fulfill({headers,json:{schema:1,withdrawn:[],extensions:data.extensions.filter(e=>!e.models)}});
    const replacement = {...entry,version,bytes:bytes.length,url,sha256:sha256Hex(bytes)};
    return route.fulfill({headers,json:{schema:1,extensions:data.extensions.map(e=>e.name===name ? replacement : e)}});
  }
  requested++;
  assert.equal(route.request().url(),portal+url);
  return route.fulfill({headers,body:bytes});
});

const select=selector=>page.locator(selector);
const manager=select(".xv-ext-manager");
const open=async()=>{
  await select('[data-shell-menu="Tools"]').waitFor();
  if (!await manager.isVisible()) {
    await select('[data-shell-menu="Tools"]').click();
    await select('[data-menu-window="extensions"]').click();
  }
  await select('[data-ext-category="models"]').click();
  await select('[data-ext-registry-entry="'+name+'"]').waitFor();
};
const installed=select('[data-ext-installed="'+name+'"]');
const enabled=select('[data-ext-installed="'+name+'"][data-ext-enabled="1"]');
const disabled=select('[data-ext-installed="'+name+'"][data-ext-enabled="0"]');
const toggle=installed.locator('[data-ext-package-action="toggle"]');
const install=select('[data-ext-package-install="'+name+'"]');
const refresh=select('[data-ext-package="registry-refresh"]');
try {
  await page.goto(base+"/?sample=aeb&lang=en",{waitUntil:"domcontentloaded"});
  await open();
  assert.equal(await select("[data-ext-registry-entry]").count(),11);
  assert.equal(requested,0);
  await manager.locator("input[aria-label]").first().fill("  SURVEY PLANE ");
  assert.equal(await select("[data-ext-registry-entry]").count(),1);
  await install.click();
  await enabled.waitFor();
  assert.equal(requested,1);
  assert.match(await installed.innerText(),/Survey quadrotor.*Survey plane/);
  assert.equal(await select('[data-ext-sandbox^="'+name+'"]').count(),0);
  await toggle.click();
  await disabled.waitFor();
  offline=true;
  await page.reload({waitUntil:"domcontentloaded"});
  await open();
  await disabled.waitFor();
  await toggle.click();
  await enabled.waitFor();
  offline=false;
  version="1.1.0";
  script=true;
  await refresh.click();
  await install.waitFor();
  assert.match(await install.innerText(),/update/i);
  await install.click();
  await select('[data-ext-package-notice="error"]').waitFor();
  assert.ok((await installed.innerText()).includes(entry.version));
  script=false;
  await refresh.click();
  await install.click();
  await installed.filter({hasText:version}).waitFor();
  await installed.locator("[data-ext-model-history]").filter({hasText:entry.version}).waitFor();
  await page.reload({waitUntil:"domcontentloaded"});
  await open();
  await installed.locator("[data-ext-model-history]").filter({hasText:entry.version}).waitFor();
  await installed.locator('[data-ext-package-action="remove"]').click();
  await installed.waitFor({state:"detached"});
  partial=true;
  await page.reload({waitUntil:"domcontentloaded"});
  await open();
  await install.waitFor();
  assert.equal(await select("[data-ext-registry-entry]").count(),10);
  assert.equal(await select('[data-ext-registry-entry="'+hidden+'"]').count(),0);
  partial=false;
  legacyCatalog=true;
  await page.reload({waitUntil:"domcontentloaded"});
  await open();
  await install.waitFor();
  assert.equal(await installed.count(),0);
  const before=requested;
  await install.click();
  await installed.filter({hasText:entry.version}).waitFor();
  assert.equal(requested,before,"use the bundled model archive if the site still only serves map packages");
  await installed.locator('[data-ext-package-action="remove"]').click();
  await installed.waitFor({state:"detached"});
  // The site can advance between selecting a card and explicitly installing it.
  // The selected, locally available revision should remain installable.
  await page.goto(base+"/?sample=aeb&lang=en&renderer=2d");
  await select("[data-model-toggle]").click();
  await select("[data-model-source]").selectOption("pack");
  await select("[data-model-online]").click();
  await select('[data-model-card="survey-quad"]').click();
  const button=select('[data-model-install="'+name+'"]');
  await button.waitFor();
  legacyCatalog=false;
  await button.click();
  await button.waitFor({state:"detached"});
  assert.equal(requested,before,"do not silently switch to a newer release");
  const installedVersion=await page.evaluate(name=>window.__xvExt.list().find(e=>e.name===name)?.version,name);
  assert.equal(installedVersion,entry.version);
  assert.deepEqual(errors,[]);
  console.log("OK model catalog, bilingual search, installation, offline persistence, toggle, script rejection, update, removal");
} finally {await browser.close();}
