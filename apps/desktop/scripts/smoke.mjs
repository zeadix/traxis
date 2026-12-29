// Local, cross-platform smoke test for an installed or unpacked traxis executable.
// Use the binary inside a macOS .app, or the unpacked Linux binary, not a launcher.
import assert from "node:assert/strict";
import {spawn,spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {once} from "node:events";
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,statSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";

assert(process.argv[2],"node apps/desktop/scripts/smoke.mjs <desktop executable>");
const executable=resolve(process.argv[2]);
assert(statSync(executable).isFile(),"Pass the native executable, not its directory");
const samples=fileURLToPath(new URL("../../web/public/",import.meta.url));
const root=mkdtempSync(join(realpathSync(tmpdir()),"traxis desktop "));
const profile=join(root,"profile");
const recordings=join(root,"录制 data");
const resultPath=join(root,"observations.jsonl");
const env={...process.env,XV_SMOKE_RESULT:resultPath,HOME:profile,
  XDG_CACHE_HOME:join(profile,"cache"),XDG_CONFIG_HOME:join(profile,"config"),XDG_DATA_HOME:join(profile,"data"),
  WEBKIT_DISABLE_COMPOSITING_MODE:"1",WEBKIT_DISABLE_DMABUF_RENDERER:"1"};
if(process.platform==="win32"){
  env.LOCALAPPDATA=join(profile,"Local");
  env.APPDATA=join(profile,"Roaming");
}
if(process.platform==="darwin")env.CFFIXED_USER_HOME=profile;
delete env.XV_MCP;

async function check(label,path,want="open"){
  writeFileSync(resultPath,"");
  // WebView2 can keep the previous browser profile locked after the host exits.
  // Isolate the browser per launch, but retain the native conversion cache.
  if(process.platform==="win32")env.WEBVIEW2_USER_DATA_FOLDER=mkdtempSync(join(profile,"WebView-"));
  if(path)statSync(path);
  const app=spawn(executable,path?[path]:[],{env,stdio:process.env.TRAXIS_SMOKE_DEBUG==="1"?"inherit":"ignore"});
  const exited=once(app,"exit");
  let failure;
  exited.catch(error=>failure=error);
  try{
    const deadline=Date.now()+180_000;
    while(Date.now()<deadline){
      if(failure)throw failure;
      assert.equal(app.exitCode,null,label+" exited unexpectedly");
      // Ignore an incomplete final write until the next poll.
      const rows=readFileSync(resultPath,"utf8").split("\n").slice(0,-1).filter(Boolean).map(s=>JSON.parse(s));
      const errorRow=rows.find(r=>r.event==="error");
      if(errorRow&&want!=="error")throw Error(label+": "+(errorRow.message??"application reported an error"));
      const row=rows.find(r=>r.event===want);
      if(row){
        if(want==="open")assert(row.channels>0,label+" opened no channels");
        console.log("OK",label);
        return row;
      }
      await delay(150);
    }
    throw Error(label+" timed out");
  }finally{
    if(app.pid&&app.exitCode===null&&app.signalCode===null){
      if(process.platform==="win32"){
        // Stop only the smoke process and its WebView descendants.
        const result=spawnSync("taskkill.exe",["/PID",String(app.pid),"/T","/F"],{timeout:15000});
        if(result.status!==0)app.kill();
      }else app.kill();
      const timer=setTimeout(()=>app.kill("SIGKILL"),5000);
      try{await exited;}finally{clearTimeout(timer);}
    }
  }
}

function copyFixtureDirectory(source,target){
  mkdirSync(target);
  for(const entry of readdirSync(source,{withFileTypes:true})){
    const from=join(source,entry.name),to=join(target,entry.name);
    if(entry.isDirectory())copyFixtureDirectory(from,to);
    else{
      assert(entry.isFile(),"Expected a regular file in the restored smoke fixture");
      copyFileSync(from,to);
    }
  }
}

async function scenarios(){
  mkdirSync(profile);
  await check("startup",undefined,"started");
  if(process.argv[3]==="--startup-only")return;
  mkdirSync(recordings);
  const dir=join(recordings,"目录 capture.xvp");
  const bundle=join(recordings,"单文件 capture.xvp");
  const mcap=join(recordings,"城市 capture.mcap");
  const broken=join(recordings,"broken.xvp");
  copyFixtureDirectory(join(samples,"ros-samples/misc-ros2"),dir);
  assert(statSync(join(dir,"index.bin")).size>0,"The copied directory fixture has no index");
  copyFileSync(join(samples,"ros-samples/misc-ros2.xvp"),bundle);
  copyFileSync(join(samples,"convert-fixture.mcap"),mcap);
  writeFileSync(broken,"invalid");
  const hash=()=>createHash("sha256").update(readFileSync(mcap)).digest("hex");
  const sha=hash();
  assert.equal((await check("directory",dir)).bundle,false);
  assert.equal((await check("single file",bundle)).bundle,true);
  const {url}=await check("native MCAP conversion",mcap);
  const key=basename(dirname(url));
  assert.match(key,/^[a-f0-9]{64}$/);
  assert.equal(readFileSync(join(url,".conversion-key"),"utf8").trim(),key);
  assert(existsSync(join(url,".build-complete")));
  const manifest=join(url,"manifest.json");
  assert.equal(JSON.parse(readFileSync(manifest,"utf8")).source.full_sha256,sha);
  const before=statSync(manifest,{bigint:true});
  assert.equal((await check("cache reuse",mcap)).url,url);
  const after=statSync(manifest,{bigint:true});
  assert.equal(after.mtimeNs,before.mtimeNs);
  assert.equal(after.ino,before.ino);
  assert.equal(hash(),sha);
  assert(!existsSync(mcap.slice(0,-5)+".xvp"));
  await check("reject invalid package",broken,"error");
  console.log("PASS",process.platform,process.arch,"6 desktop checks");
}
try{await scenarios();}catch(error){
  console.error("Desktop scenario failed:",error);
  throw error;
}finally{
  // Rescan on each retry, including files created during WebView shutdown.
  for(let attempt=0;;attempt++){
    try{rmSync(root,{recursive:true,force:true});break;}
    catch(error){
      if(attempt>=30||!["EBUSY","ENOTEMPTY","EPERM","EACCES"].includes(error.code))throw error;
      await delay(500);
    }
  }
}
