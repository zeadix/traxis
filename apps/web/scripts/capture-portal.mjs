// UI documentation only. Restrict capture to a clean, local viewer and the
// checked-in catalogue of public synthetic projects. Do not read user files.
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {createServer,preview} from "vite";
import {createHash} from "node:crypto";
import {readFileSync,writeFileSync,mkdirSync,existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";
process.chdir(fileURLToPath(new URL("..",import.meta.url)));
const {samples,languages,layouts}=JSON.parse(readFileSync("portal/catalog.json"));
const readme=process.argv.includes("--readme");
// Incremental captures, e.g. node scripts/capture-portal.mjs --dev --only=tracking,regression --refresh
// --dev compiles the current sources, using an isolated loopback instance without HMR.
const scenarios=JSON.parse(readFileSync("src/showcase/projects.json"));
const ids=process.argv.find(arg=>arg.startsWith("--only="))?.slice(7).split(",");
const dev=process.argv.includes("--dev");
const all=[...new Set([...samples.map(s=>s.id),...Object.keys(scenarios)])];
if(ids) {
  if(readme) throw Error("--only targets the portal gallery, not the README");
  for(const id of ids) assert.ok(all.includes(id),"Unknown sample "+id);
}
const selected=ids?[...new Set(ids)]:all;
const plain = new Set(["images-ros2","simple-ros2","sequence","gps-recovery","protocols","acoustics"]);
const output=resolve(readme?"../../docs/images/projects":"../../docs-site/public/learn");
mkdirSync(output,{recursive:true});
const times={tracking:14,regression:14,streaming:4,faults:11,sequence:16,"gps-recovery":18,protocols:15,acoustics:12,fusion:14,lidar:3,drive:4,quadruped:12.08,arm:7,grasp:6,amr:8,humanoid:7,regen:19.8,can:19.6,aeb:19.6,force:18.32,shoal:15,"gust-flight":15};

// Besides in-browser generators, only use the public synthetic projects
// produced by tests/synth and tests/ros. Never navigate to a Markdown URL.
const syntheticPackages=new Set(["amr","arm","grasp","humanoid","misc-ros2"]);
function validTime(sample,t){
  if(sample.duration==="snapshot")return t===undefined;
  if(!t||!Number.isFinite(Number(t)))return false;
  if(sample.local)return sample.events?.some(event=>event.time===Number(t));
  return Number(t)>=0&&Number(t)<sample.duration;
}
// Keep one set of screenshots. Localized links open the same event in each UI language.
const readmes={en:"README.md",zh:"README.zh-CN.md",de:"README.de.md",ja:"README.ja.md"};
function readmeProjects(locale){
  const md=readFileSync("../../"+readmes[locale],"utf8");
  const header=md.split("\n[![")[0];
  for(const [other,file] of Object.entries(readmes)){
    if(other!==locale)assert.ok(header.includes("]("+file+")"),"Missing "+file+" in "+readmes[locale]);
  }
  assert.ok(header.includes("https://traxis.zeadix.com/"+locale+"/download/"),"Missing localized download link");
  // Use linked Markdown images so previews that filter raw HTML keep the gallery.
  const links=md.matchAll(/\[!\[[^\]\n]+\]\(docs\/images\/projects\/([\w-]+)\.webp\)\]\(https:\/\/traxis\.zeadix\.com\/app\/\?([^\s)]+)\)/g);
  const projects=new Map();
  for(const [,name,query] of links){
    const params=new URLSearchParams(query);
    const {sample:id,t,lang,skin,theme,layout,panel}=Object.fromEntries(params);
    const sample=samples.find(s=>s.id===id&&(s.local||syntheticPackages.has(id)));
    const validName=name===id||name===id+"-"+theme||(layout&&name===id+"-alt");
    const expectedKeys=4+Number(t!==undefined)+Number(!!layout)+Number(!!panel);
    if(!sample||!validName||projects.has(name)||lang!==locale||!languages.includes(lang)||!validTime(sample,t)||
      params.size!==expectedKeys||(layout&&!layouts.some(l=>l.sample===id&&l.id===layout))||
      (panel&&!(id==="misc-ros2"&&panel==="topicGraph"))||
      !["studio","cloud","paper","cockpit"].includes(skin)||!["light","dark"].includes(theme)){
      throw Error("Invalid README example or event: "+name);
    }
    projects.set(name,{id,lang,skin,theme,layout,panel,time:t===undefined?null:Number(t)});
  }
  const images=md.match(/!\[[^\]\n]*\]\(docs\/images\/projects\/|<img [^>]*src="docs\/images\/projects\//g);
  if(!projects.size||projects.size!==images?.length){
    throw Error("Expected one linked Markdown image per README project screenshot");
  }
  return projects;
}
const projects=readme?readmeProjects("zh"):null;
if(readme&&process.argv.includes("--check")){
  for(const locale of Object.keys(readmes)){
    if(locale==="zh")continue;
    const expected=[...projects].map(([name,p])=>[name,{...p,lang:locale}]);
    assert.deepEqual([...readmeProjects(locale)],expected,"Gallery mismatch in "+readmes[locale]);
  }
  for(const name of projects.keys()){
    const file=resolve(output,name+".webp");
    if(!existsSync(file)||readFileSync(file).toString("ascii",8,12)!=="WEBP"){
      throw Error("Missing or invalid README screenshot: "+file);
    }
  }
  console.log("Verified "+projects.size+" README screenshots and example links across four languages");
  process.exit(0);
}
// Move closer to the device for the two-column theme previews using the 3D
// viewport's own wheel control. Keep the full timeline and instruments visible.
const closeUps={
  "steering-light":3,"quadruped-light":3,"quad-flight-light":9,"force-light":4,
  "wheel-leg":3,"bimanual-alt":4,"quad-flight-alt":9,"usv-alt":5,
  hexapod:3,tracked:3,"quad-load":4,arm:3,humanoid:2,grasp:2,amr:2
};
const bind={host:"127.0.0.1",port:0};
const server=dev
  ? await (await createServer({server:{...bind,hmr:false},logLevel:"error",cacheDir:"node_modules/.vite-capture"})).listen()
  : await preview({configFile:false,preview:bind,logLevel:"error"});
const base="http://127.0.0.1:"+server.httpServer.address().port;
const browser=await chromium.launch({args:["--enable-unsafe-swiftshader"]});
const codec=await browser.newPage();
const full=readme?!process.argv.includes("--missing"):process.argv.includes("--refresh");
// Only the approved generated standard bundle may supply streamed frames.
// Serve that verified buffer by byte range even if the preview has no media.
function serveStream(page){
  const file=readFileSync(".dev-samples/showcase/stream-standard.xvp");
  const {standard}=JSON.parse(readFileSync("src/showcase/streamDigests.json"));
  assert.equal(createHash("sha256").update(file).digest("hex"),standard.sha256,"Unexpected standard stream digest");
  return page.route(base+"/showcase/stream-standard.xvp",route=>{
    const req=route.request();
    const headers={"accept-ranges":"bytes",etag:'"'+standard.sha256+'"',"content-type":"application/octet-stream"};
    const range=req.headers().range?.match(/^bytes=(\d+)-(\d*)$/);
    const start=range?Number(range[1]):0;
    const end=range?.[2]?Math.min(file.length-1,Number(range[2])):file.length-1;
    if(start>end)return route.fulfill({status:416});
    headers["content-length"]=String(end-start+1);
    if(range)headers["content-range"]="bytes "+start+"-"+end+"/"+file.length;
    return route.fulfill({status:range?206:200,headers,body:req.method()==="HEAD"?undefined:file.subarray(start,end+1)});
  });
}

async function prepareScenario(id,page){
  page.setDefaultTimeout(15000);
  if(id==="tracking"){
    await page.locator('[data-entity="crosswalk"]').first().press("Enter");
    await page.locator('[data-map-target$=":crosswalk"]').waitFor();
    await page.locator('[data-plot-target="crosswalk"]').waitFor();
  }else if(id==="regression"){
    for(const side of ["A","B"])await page.locator('[data-compare-scene="'+side+'"] canvas').first().waitFor();
    await page.locator("[data-compare-delta]").filter({hasText:"50/301"}).waitFor();
  }else if(id==="streaming"){
    await page.locator("[data-camera] canvas[data-pts-us]").nth(8).waitFor();
  }else if(id==="faults"){
    const health=page.locator("[data-panel-type=health]");
    await health.locator(".xv-btn--primary").click();
    await health.locator("[data-health-results] tbody tr").first().waitFor();
    await health.locator('input[type="search"]:enabled').waitFor();
  }else if(id==="sequence"){
    await page.locator(".xv-mcap-nav").waitFor();
    await page.locator('[data-panel-type="raw"]').filter({hasText:/segment.{0,8}2/}).waitFor();
  }else if(id==="gps-recovery"){
    await page.locator('[data-map-state="ready"][data-map-count="241"]').waitFor();
  }else if(id==="protocols"){
    for(const kind of ["demoCockpit","A1","M1"])await page.locator('[data-pro-kind="'+kind+'"] .pr-scene canvas[aria-label]').first().waitFor();
  }else if(id==="acoustics"){
    await page.locator('.xv-audio input[type="range"][max="30"]').waitFor();
    await page.locator('[data-media-kind="image"][data-log-ns="12000000000"]').waitFor();
  }
  await page.mouse.move(0,0);
  await page.evaluate(()=>document.fonts.ready);
}

async function capture(name,{id,lang,skin,theme,whole=readme||id==="regression"||id==="misc-ros2-bundle",time=times[id],layout,panel}){
  const file=resolve(output,name+".webp");
  if(!full&&existsSync(file))return;
  const viewport=!readme?{width:1440,height:900}:
    ["fusion","lidar"].includes(name)?{width:1600,height:964}:{width:1344,height:816};
  const page=await browser.newPage({viewport,locale:readme?"zh-CN":"en-US",colorScheme:theme});
  try{
    await page.route("**/*",r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
    if(id==="streaming")await serveStream(page);
    const params=new URLSearchParams({sample:id,lang,skin,theme});
    if(time!=null)params.set("t",String(time));
    if(layout)params.set("layout",layout);
    if(panel)params.set("panel",panel);
    await page.goto(base+"/?"+params);
    const area=page.locator("[data-xv-workspace]").first();
    await area.waitFor({timeout:12000});
    if(readme){
      if(time!=null)await page.waitForFunction(label=>document.querySelector(".xv-player__time")?.textContent===label,
        time.toFixed(2)+"s",{timeout:10000});
      if(layout)await page.locator('[data-demo-layout="'+layout+'"][aria-pressed=true]').waitFor({timeout:10000});
      if(panel)await page.locator('[data-panel-type="'+panel+'"]').first().waitFor({timeout:10000});
      if(name!=="fusion"){
        // Keep the layout library in the cover only. Close its tab group via
        // the actual window switches so the panels reflow to the new width.
        const left=page.locator('[data-window-switch][aria-pressed=true]:not([data-window-switch=timeline])');
        for(let n=0;n<4&&await left.count();n++)await left.first().click();
        await left.first().waitFor({state:"hidden",timeout:4000});
        await page.mouse.move(0,0);
      }
      await page.evaluate(()=>document.fonts.ready);
    }
    if(Object.hasOwn(scenarios,id))await prepareScenario(id,page);
    if(!plain.has(id)){
      await page.waitForFunction(()=>window.__xvSceneRef && document.querySelector("canvas.xv-scene-canvas")?.width>10,null,{timeout:10000});
    }
    if(id==="fusion"){
      const overlay=layout==="demo:fusion:1"
        ?page.locator('[data-panel-type="image"] [data-calibration]').first()
        :page.locator("[data-camera] [data-projection-ns]").nth(3);
      await overlay.waitFor({timeout:10000});
    }
    await page.waitForTimeout(readme?1000:id==="drive"||id==="grasp"?1300:520);
    if(readme&&closeUps[name]){
      await page.locator("canvas.xv-scene-canvas").first().hover();
      for(let i=0;i<closeUps[name];i++){
        await page.mouse.wheel(0,-100);
        await page.waitForTimeout(55);
      }
      await page.mouse.move(0,0);
      await page.waitForTimeout(380);
    }
    const buff=whole?await page.screenshot():await area.screenshot();
    const url=await codec.evaluate(async src=>{
      const image=new Image();image.src=src;await image.decode();
      const canvas=document.createElement("canvas");
      canvas.width=image.width;canvas.height=image.height;
      canvas.getContext("2d").drawImage(image,0,0);
      return canvas.toDataURL("image/webp",.91);
    },"data:image/png;base64,"+buff.toString("base64"));
    if(!url.startsWith("data:image/webp;"))throw Error("no WebP encoder");
    writeFileSync(file,Buffer.from(url.split(",")[1],"base64"));
    console.log(name);
  }catch(e){console.error(id,e.message);process.exitCode=1;}
  finally{await page.close();}
}
try{
  if(projects){
    for(const [name,project] of projects)await capture(name,project);
  }else{
    for (const lang of languages)for (const id of selected){
      const theme=["misc-ros2-bundle","tracking","streaming","acoustics","protocols","lidar","fusion","gust-flight","quadruped","usv","force","can"].includes(id)?"dark":"light";
      await capture(lang==="en"?id:id+"-"+lang,{id,lang,skin:"studio",theme});
    }
    if(!ids)for (const lang of languages)for(const skin of ["studio","cloud","paper","cockpit"])for(const theme of ["light","dark"])
      await capture(skin+"-"+theme+"-"+lang,{id:"aeb",lang,skin,theme,whole:true});
  }
}finally{await browser.close();if(dev)await server.close();else{server.httpServer.close();server.httpServer.closeAllConnections();}}
