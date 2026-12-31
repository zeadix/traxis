// A reproducible product catalogue. Load the workbench's own registries offline,
// without a running browser, private data, user preferences or installed plug-ins.
import {createServer} from "vite";
import {fileURLToPath} from "node:url";
import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
import assert from "node:assert/strict";
process.chdir(fileURLToPath(new URL("..",import.meta.url)));
globalThis.location=new URL("http://localhost/");
globalThis.document={baseURI:location.href,documentElement:{},addEventListener(){}};
globalThis.localStorage={getItem:()=>null,setItem(){}};
// SSR has a different optimizer graph. Do not overwrite a running workbench's
// prebundled JSX runtime while refreshing the sample catalogue.
const vite=await createServer({configFile:false,cacheDir:"node_modules/.vite-portal",
  server:{middlewareMode:true,hmr:false,ws:false,watch:null},logLevel:"silent"});
try {
  const load=path=>vite.ssrLoadModule("/src/"+path+".ts");
  const {setLocale,t,languageNames}=await load("i18n");
  const {scenarioAt}=await load("showcase/projects");
  const {moments,words}=await load("showcase/guide");
  const {localSamples}=await load("start/catalog");
  const {buildPanelLibrary}=await load("layout/panelLibrary");
  const {categories,robotSections}=await load("layout/panelCatalog");
  const {demos,demoIds,demoInner,demoEntry}=await load("telemetry/projects");
  const {matchProjects}=await load("layout/layouts");
  const {projects}=await load("layout/projects");
  const {applyTemplate,TEMPLATE_DEFS}=await load("panels/registry");
  const panels=new Map(),samples=new Map(),layouts=new Map(),groups={},sections={};
  const languages=Object.keys(languageNames);
  // The public drive generator provides two fixes. The GPS project selects a
  // table for JSON position fields and a raw message for a CDR-only source.
  // Reproduce its channel shape without requiring a recording in the checkout.
  const drive=[
    {id:15,topic:"/localization/pose",encoding:"json",schemaName:"json",paths:["lat","lon"]},
    {id:37,topic:"/vehicle/gps/fix",encoding:"cdr",schemaName:"sensor_msgs/msg/NavSatFix",paths:["latitude","longitude"]},
    {id:1,topic:"/vehicle/state",encoding:"json",schemaName:"json",paths:["speed_kph","steering_deg"]},
  ];
  const flight=[{id:1,topic:"/quad-flight/state",encoding:"json",schemaName:"traxis.pro.quad-flight",
    paths:["roll_deg","pitch_deg","altitude_m","rc.0"]}];
  const defaults=matchProjects([],[]);
  const roadViews=matchProjects(drive,[]);
  const airViews=matchProjects(flight,[]);
  const row=(list,id,fields)=>{if(!list.has(id))list.set(id,{id,...fields,title:{}});return list.get(id)};
  for(const lang of languages){
    await setLocale(lang,false);
    for(const [id,key] of Object.entries(categories))(groups[id]??={})[lang]=t(key);
    for(const [id,key] of Object.entries(robotSections))(sections[id]??={})[lang]=t(key);
    for(const sample of localSamples()){
      const item=row(samples,sample.id,{group:sample.group,duration:sample.duration,description:{},local:!!sample.telemetry || (!!scenarioAt(sample.url) && sample.id!=="streaming")});
      const steps=moments(sample.id,lang);
      if(steps) {
        const events=item.events??=steps.map(({at})=>({time:at,title:{}}));
        steps.forEach(({label},i)=>events[i].title[lang]=label);
      }
      item.title[lang]=sample.name;
      item.description[lang]=sample.desc;
    }
    const base=new Set();
    for(const project of [undefined,...demoIds]){
      for(const entry of buildPanelLibrary(project,[])){
        const id=entry.type??entry.tool;
        if(!id)continue;
        const item=row(panels,id,{group:entry.group,section:entry.section,tool:entry.tool?true:undefined});
        item.title[lang]=entry.label;
        if (!project)base.add(id);
        else if(!base.has(id)&&lang==="zh")(item.demo??=[]).push(project);
      }
    }
    const layout=(id,title,inner,sample)=>{
      const types=Object.fromEntries(Object.entries(inner.windows).map(([k,v])=>[k,v.type]));
      const item=row(layouts,id,{sample,tree:inner.tree,types});
      item.title[lang]=title;
    };
    for (const {id} of defaults){
      const views=["parking","perception","gps"].includes(id)?roadViews:id==="px4"?airViews:defaults;
      layout("project:"+id,t(projects[id].title),views.find(match=>match.id===id).preview);
    }
    for (const def of TEMPLATE_DEFS) {
      if (Object.hasOwn(projects,def.id)&&def.id!=="remote") continue;
      layout("template:"+def.id,t(def.nameKey)+(def.id==="remote"?" · "+t("panel.raw"):""),applyTemplate(def,[],[]).layout.inner);
    }
    for(const id of demoIds){
      const demo=demos[id];
      const events=samples.get(id).events??=demo.moments.map(([time])=>({time,title:{}}));
      demo.moments.forEach(([,key],i)=>events[i].title[lang]=t(key));
      demo.layouts.forEach(({title},i)=>layout(demoEntry(id,i),t(title),demoInner(id,i,[]),id));
    }
  }
  const version=JSON.parse(readFileSync("package.json")).version;
  const showcases=JSON.parse(readFileSync("src/start/categories.json")).map(([id,text,list])=>({
    id,title:Object.fromEntries(languages.map(lang=>[lang,words(text,lang)])),samples:list.split(" "),
  }));
  const covered=new Set(showcases.slice(1).flatMap(c=>c.samples));
  assert.deepEqual(covered,new Set(samples.keys()));
  const data={version,languages,groups,sections,categories:showcases,panels:[...panels.values()],samples:[...samples.values()],layouts:[...layouts.values()]};
  for(const item of [...data.samples,...data.panels,...data.layouts])for(const l of languages)assert.ok(item.title[l],item.id+" "+l);
  const json=JSON.stringify(data,null,2)+String.fromCharCode(10);
  const path="portal/catalog.json";
  if(process.argv.includes("--check")){
    assert.ok(readFileSync(path,"utf8")===json,"Regenerate portal catalogue with node apps/web/scripts/export-portal.mjs");
  }else{mkdirSync("portal",{recursive:true});writeFileSync(path,json);}
  console.log("traxis",version,panels.size,"panels + tools,",samples.size,"examples,",layouts.size,"layouts");
} finally { await vite.close(); }
