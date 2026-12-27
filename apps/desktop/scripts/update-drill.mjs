// Offline acceptance harness. No package manager, network service or production
// key. Require the throwaway public key and verify before unpacking.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {architecture,unpack} from "./check-products.mjs";

const digest=file=>createHash("sha256").update(readFileSync(file)).digest("hex");

// Do not remove the previous payload before the health check. The staging
// directory, backup and live copy are on the same temporary filesystem.
export function activate(root,check){
  const live=join(root,"active"),backup=join(root,"backup"),stage=join(root,"stage");
  assert(!existsSync(backup),"Previous rollback not complete");
  renameSync(live,backup);
  try{
    renameSync(stage,live);
    check(live);
  }catch(error){
    if(existsSync(live))renameSync(live,stage);
    renameSync(backup,live);
    throw error;
  }
  rmSync(backup,{recursive:true});
}

export function candidate(directory){
  const manifest=JSON.parse(readFileSync(join(directory,"latest.json")));
  const name="traxis-desktop-linux-x86_64-"+manifest.version+".deb";
  assert.match(name,/^traxis-desktop-linux-x86_64-\d+\.\d+\.\d+(?:[-+][\w.-]+)?\.deb$/);
  const updates=manifest.platforms["linux-x86_64-deb"];
  const assets=manifest.assets.filter(a=>a.name===name);
  assert.equal(assets.length,1,"Ambiguous target");
  assert.equal(assets[0].url,updates.url);
  assert(updates.url.endsWith("/"+name)&&updates.signature,"Missing signed update");
  const file=join(directory,name);
  assert.equal(digest(file),assets[0].sha256,"Candidate digest mismatch");
  return file;
}

function drill(directory,previous){
  assert(process.env.TRAXIS_UPDATER_PUBLIC_KEY,"Expected an isolated public key");
  execFileSync("cargo",["run","--locked","--quiet","-p","xv-cli","--example","verify-update","--",directory],
    {stdio:"inherit"});
  const file=candidate(directory);
  const root=mkdtempSync(join(tmpdir(),"traxis upgrade "));
  const live=join(root,"active"),stage=join(root,"stage"),active=join(live,"xvdata-desktop");
  const smoke=fileURLToPath(new URL("./smoke.mjs",import.meta.url));
  const launch=()=>execFileSync(process.execPath,[smoke,active,"--startup-only"],{stdio:"inherit",timeout:200000});
  try{
    const executable=unpack(file,"deb",join(root,"unpacked"));
    architecture(executable,"linux-x86_64");
    mkdirSync(live);
    mkdirSync(stage);
    copyFileSync(previous||executable,active);
    copyFileSync(executable,join(stage,"xvdata-desktop"));
    const original=digest(active);
    launch();
    assert.throws(()=>activate(root,()=>{
      assert.equal(digest(active),digest(executable));
      throw Error("injected failed health check");
    }),/injected failed health check/);
    assert.equal(digest(active),original);
    launch();
    console.log("PASS rollback restored the original desktop and relaunched it");
    activate(root,launch);
    assert.equal(digest(active),digest(executable));
    console.log("PASS offline payload activation",previous?"with supplied baseline":"(same-build rehearsal)");
  }finally{rmSync(root,{recursive:true,force:true});}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)drill(resolve(process.argv[2]),process.argv[3]);
