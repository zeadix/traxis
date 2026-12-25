// UI documentation only. Restrict capture to a clean, local viewer and the
// checked-in catalogue of public synthetic projects. Do not read user files.
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {preview} from "vite";
import {readFileSync,writeFileSync,mkdirSync,existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";
process.chdir(fileURLToPath(new URL("..",import.meta.url)));
const {samples,languages,layouts}=JSON.parse(readFileSync("portal/catalog.json"));
const readme=process.argv.includes("--readme");
const output=resolve(readme?"../../docs/images/projects":"../../docs-site/public/learn");
mkdirSync(output,{recursive:true});
const times={fusion:14,lidar:3,drive:4,quadruped:12.08,arm:7,grasp:6,amr:8,humanoid:7,regen:19.8,can:19.6,aeb:19.6,force:18.32,shoal:15,"gust-flight":15};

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
  const links=md.matchAll(/\[!\[[^\]\n]+\]\(docs\/images\/projects\/([\w-]+)\.webp\)\]\(https:\/\/traxis\.zeadix\.com\/viewer\/\?([^\s)]+)\)/g);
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
const server=await preview({configFile:false,preview:{host:"127.0.0.1",port:0},logLevel:"error"});
const base="http://127.0.0.1:"+server.httpServer.address().port;
const browser=await chromium.launch({args:["--enable-unsafe-swiftshader"]});
const codec=await browser.newPage();
const full=readme?!process.argv.includes("--missing"):process.argv.includes("--refresh");
async function capture(name,{id,lang,skin,theme,whole=readme,time=times[id],layout,panel}){
  const file=resolve(output,name+".webp");
  if(!full&&existsSync(file))return;
  const viewport=!readme?{width:1440,height:900}:
    ["fusion","lidar"].includes(name)?{width:1600,height:964}:{width:1344,height:816};
  const page=await browser.newPage({viewport,locale:readme?"zh-CN":"en-US",colorScheme:theme});
  try{
    await page.route("**/*",r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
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
    if(!["images-ros2","simple-ros2"].includes(id)){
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
    for (const lang of languages)for (const {id} of samples){
      const theme=["lidar","fusion","gust-flight","quadruped","usv","force","can"].includes(id)?"dark":"light";
      await capture(lang==="en"?id:id+"-"+lang,{id,lang,skin:"studio",theme});
    }
    for (const lang of languages)for(const skin of ["studio","cloud","paper","cockpit"])for(const theme of ["light","dark"])
      await capture(skin+"-"+theme+"-"+lang,{id:"aeb",lang,skin,theme,whole:true});
  }
}finally{await browser.close();server.httpServer.close();server.httpServer.closeAllConnections();}
