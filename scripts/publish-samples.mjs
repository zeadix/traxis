#!/usr/bin/env node
// Build the reviewed public corpus in memory only. A dry run makes no HTTP requests.
import {createHash} from "node:crypto";
import {open,realpath} from "node:fs/promises";
import {constants} from "node:fs";
import {fileURLToPath,pathToFileURL} from "node:url";
import {join} from "node:path";
import approved from "../apps/web/src/start/sampleDigests.json" with {type:"json"};
import streams from "../apps/web/src/showcase/streamDigests.json" with {type:"json"};
import robots from "../apps/web/src/showcase/robotDigests.json" with {type:"json"};
import lock from "./fixtures.lock.json" with {type:"json"};
import {STRINGS} from "../apps/web/src/i18n.ts";
import {builtins,localUrl} from "../apps/web/src/start/releaseSamples.ts";
import de from "../apps/web/src/locales/de.json" with {type:"json"};
import fr from "../apps/web/src/locales/fr.json" with {type:"json"};
import ja from "../apps/web/src/locales/ja.json" with {type:"json"};

const root=fileURLToPath(new URL("../apps/web/public/",import.meta.url));
const generated=fileURLToPath(new URL("../apps/web/.dev-samples/showcase/",import.meta.url));
const reviews=fileURLToPath(new URL("../apps/web/.dev-samples/robot-review/",import.meta.url));
const hash=data=>createHash("sha256").update(data).digest("hex");
const digest=/^[a-f0-9]{64}$/;
const budget=32*1024*1024;

function translated(key) {
  const en=STRINGS.en[key];
  const values={zh:STRINGS.zh[key],en,de:de[en],fr:fr[en],ja:ja[en]};
  if (Object.values(values).some(v=>typeof v!=="string" || !v.trim())) throw Error("Missing sample translation: "+key);
  return values;
}

async function readReviewed(name,size,base=root) {
  const file=join(base,name);
  if (await realpath(file)!==file) throw Error("Unexpected sample symlink: "+name);
  const handle=await open(file,constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info=await handle.stat();
    if (!info.isFile() || info.size!==size) throw Error("Unexpected sample size: "+name);
    const bytes=Buffer.alloc(size+1);
    let read=0;
    while (read<bytes.length) {
      const {bytesRead}=await handle.read(bytes,read,bytes.length-read);
      if (!bytesRead) break;
      read+=bytesRead;
    }
    if (read!==size) throw Error("Sample changed while being read: "+name);
    return bytes.subarray(0,size);
  } finally { await handle.close(); }
}

export async function buildPack({read=readReviewed,withStreams=false,withRobots=false}={}) {
  if (builtins.length!==11 || Object.keys(approved).length!==11) throw Error("Unexpected sample count");
  const files=new Map();
  let total=0;
  const samples=builtins.map(([id,group,title,description,durationSec,layoutId])=>{
    const review=withRobots && (id==="amr"||id==="arm");
    const sample=review?robots[id]:approved[id];
    const entryUrl=localUrl(id,group);
    if (sample?.path!==entryUrl || !sample.files.length || !sample.revision)
      throw Error("Unapproved sample: "+id);
    // The review can replace only the same five generated files as its
    // pinned predecessor. It cannot add a new path to the public pack.
    if(review && sample.files.length!==approved[id].files.length)
      throw Error("Unexpected robot review files: "+id);
    for (const {path,bytes,sha256} of sample.files) {
      const name=path.slice(1);
      if (!(entryUrl.endsWith(".xvp")?path===entryUrl:path.startsWith(entryUrl+"/")) ||
          !/^(?:samples|ros-samples)\/[a-zA-Z0-9_./-]+$/.test(name) ||
          name.split("/").some(part=>!part || part==="." || part==="..") ||
          files.has(name) || !Number.isSafeInteger(bytes) || bytes<=0 || !digest.test(sha256) ||
          (review?!approved[id].files.some(f=>f.path===path):lock.files["apps/web/public"+path]!==sha256))
        throw Error("Invalid sample metadata: "+name);
      total+=bytes;
      if (total>budget) throw Error("Sample pack exceeds 32 MiB");
      files.set(name,{bytes,sha256,review});
    }
    return {id,group,entryUrl,revision:sample.revision,durationSec,layoutId,
      format:entryUrl.endsWith(".xvp")?"xvp-bundle":"xvp-directory", source:"synthetic",license:"MIT",
      bytes:sample.files.reduce((n,f)=>n+f.bytes,0),files:sample.files,
      title:translated(title),description:translated(description)};
  });
  // Deliberate opt-in. Never walk .dev-samples or copy arbitrary files from it.
  if (withStreams) for (const level of ["light","standard","stress"]) {
    const id="stream-"+level;
    const {bytes,sha256}=streams[level];
    const name="samples/"+id+".xvp";
    if(!Number.isSafeInteger(bytes)||bytes<=0||!digest.test(sha256)||files.has(name))
      throw Error("Invalid reviewed stream metadata: "+id);
    files.set(name,{bytes,sha256,local:id+".xvp"});
    total+=bytes;
    const cameras=level==="light"?"4 × 720p":"9 × 1080p";
    const summary=cameras+" · H.264 · 15 Hz · LiDAR "+(level==="stress"?"100 000":"10 000");
    const title={zh:"环视回放",en:"Surround replay",de:"Rundumsicht",fr:"Vue panoramique",ja:"周辺カメラ再生"};
    samples.push({id,group:"vehicle",entryUrl:"/"+name,revision:sha256,durationSec:12,
      format:"xvp-bundle",source:"synthetic",license:"MIT",bytes,files:[{path:"/"+name,bytes,sha256}],
      title:Object.fromEntries(Object.entries(title).map(([lang,label])=>[lang,label+" · "+cameras])),
      description:Object.fromEntries(Object.keys(title).map(lang=>[lang,summary]))});
  }
  const revision=hash(Buffer.from(JSON.stringify(samples)));
  const catalog=Buffer.from(JSON.stringify({schemaVersion:1,revision,samples})+"\n");
  if (total+catalog.length>budget) throw Error("Sample pack exceeds 32 MiB");
  files.set("samples/catalog.json",{bytes:catalog.length,sha256:hash(catalog),catalog});
  const bytes=Buffer.alloc(total+catalog.length);
  const index={key:"",files:{}};
  let offset=0;
  for (const name of [...files.keys()].sort()) {
    const meta=files.get(name);
    const data=meta.catalog??await read(meta.local??name,meta.bytes,meta.local?generated:meta.review?reviews:root);
    if (data.length!==meta.bytes || hash(data)!==meta.sha256) throw Error("Sample verification failed: "+name);
    bytes.set(data,offset);
    index.files[name]=[offset,data.length,meta.sha256];
    offset+=data.length;
  }
  index.key="data/"+hash(bytes)+".pack";
  return {bytes,index};
}

function parse(args) {
  const mode=args[0]??"--dry-run";
  if (mode==="--dry-run" && args.length<=1) return {mode};
  if (!["--activate","--rollback"].includes(mode) || args.length!==3 ||
      args[1]!=="--expected" || !digest.test(args[2]))
    throw Error("Usage: node scripts/publish-samples.mjs [--with-streams] [--with-robots] [--dry-run | --activate --expected SHA256 | --rollback --expected SHA256]");
  return {mode,expected:args[2]};
}

export async function publish(args,{env=process.env,send=fetch,build=buildPack}={}) {
  const withStreams=args[0]==="--with-streams";
  const withRobots=args[Number(withStreams)]==="--with-robots";
  const {mode,expected}=parse(args.slice(Number(withStreams)+Number(withRobots)));
  if((withStreams||withRobots) && mode==="--rollback")throw Error("Rollback always restores the entire previous pack");
  if (mode==="--dry-run") {
    const {index,bytes}=await build({withStreams,withRobots});
    return {mode,key:index.key,samples:builtins.length+(withStreams?3:0),files:Object.keys(index.files).length,bytes:bytes.length};
  }
  const base=env.TRAXIS_SAMPLES_PUBLISHER?.replace(/\/$/,"");
  const token=env.TRAXIS_SAMPLES_TOKEN;
  if (base!=="https://traxis-samples.zeadix.com" ||
      typeof token!=="string" || !/^[\x21-\x7e]{32,}$/.test(token)) throw Error("Missing or invalid sample publisher configuration");
  async function request(method,path,body,sha256) {
    const headers={Authorization:"Bearer "+token,"Content-Length":String(Buffer.byteLength(body)),
      "Content-Type":sha256?"application/octet-stream":"application/json"};
    if (sha256) headers["X-Sha256"]=sha256;
    let response;
    try {
      response=await send(base+"/"+path,{method,body,headers,redirect:"error",credentials:"omit",
        signal:AbortSignal.timeout(180000)});
    } catch { throw Error("Sample request failed: "+method); }
    if (response.status!==201 && !(method==="PUT" && response.status===204))
      throw Error("Sample publisher rejected "+method+" (HTTP "+response.status+")");
  }
  if (mode==="--rollback") {
    await request("POST","rollback",JSON.stringify({expected}));
    return {mode,expected};
  }
  const {index,bytes}=await build({withStreams,withRobots});
  const sha=hash(bytes);
  if (index.key!=="data/"+sha+".pack") throw Error("Invalid pack digest");
  if (sha===expected) throw Error("Candidate already matches expected version");
  await request("PUT",index.key,bytes,sha);
  await request("POST","activate",JSON.stringify({expected,index}));
  return {mode,expected,key:index.key};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try { console.log(JSON.stringify(await publish(process.argv.slice(2)))); }
  catch (error) { console.error(error.message); process.exitCode=1; }
}
