import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {buildPack,publish} from "./publish-samples.mjs";
import approved from "../apps/web/src/start/sampleDigests.json" with {type:"json"};

const hash=b=>createHash("sha256").update(b).digest("hex");
const expected="1".repeat(64);
const env={TRAXIS_SAMPLES_PUBLISHER:"https://traxis-samples.zeadix.com",TRAXIS_SAMPLES_TOKEN:"x".repeat(32)};
const activate=["--activate","--expected",expected];
const rollback=["--rollback","--expected",expected];
const pack=await buildPack();
const build=async()=>pack;

test("exact approved set, contiguous sorted offsets, deterministic bytes and five locales",async()=>{
  const {index,bytes}=pack;
  const names=Object.values(approved).flatMap(sample=>sample.files.map(file=>file.path.slice(1)));
  assert.equal(names.length,52);
  assert.deepEqual(Object.keys(index.files),[...names,"samples/catalog.json"].sort());
  assert.equal(index.key,"data/"+hash(bytes)+".pack");
  const seen=[];
  const repeat=await buildPack({read:async name=>{
    seen.push(name);
    return readFile(new URL("../apps/web/public/"+name,import.meta.url));
  }});
  assert.deepEqual(seen,names.sort());
  assert.deepEqual(repeat.index,index);
  let cursor=0;
  for(const [name,[offset,size,digest]] of Object.entries(index.files)) {
    assert.equal(cursor,offset,name);
    const body=bytes.subarray(offset,offset+size);
    assert.equal(hash(body),digest,name);
    cursor+=size;
    if(name==="samples/catalog.json") {
      const doc=JSON.parse(body.toString());
      assert.equal(doc.schemaVersion,1);
      assert.equal(doc.revision,hash(Buffer.from(JSON.stringify(doc.samples))));
      assert.deepEqual(doc.samples.map(s=>s.id).sort(),Object.keys(approved).sort());
      for (const sample of doc.samples) {
        const entry=approved[sample.id];
        assert.equal(sample.entryUrl,entry.path);
        assert.equal(sample.revision,entry.revision);
        assert.equal(sample.source,"synthetic");
        assert.equal(sample.license,"MIT");
        assert.deepEqual(sample.files,entry.files);
        assert.equal(sample.bytes,entry.files.reduce((n,f)=>n+f.bytes,0));
        for(const lang of ["zh","en","de","fr","ja"]) {
          assert.ok(sample.title[lang].trim());
          assert.ok(sample.description[lang].trim());
        }
      }
    }
  }
  assert.equal(cursor,bytes.length);
});

test("dry runs are offline and verification precedes any upload",async()=>{
  let sent=0;
  const send=()=>{sent++;throw Error("unexpected network");};
  for(const args of [[],["--dry-run"]]) {
    const info=await publish(args,{env:{},send,build});
    assert.equal(info.samples,11);
    assert.equal(info.key,pack.index.key);
  }
  const damaged=()=>buildPack({read:async(_,size)=>Buffer.alloc(size)});
  await assert.rejects(publish(activate,{env,send,build:damaged}),/verification failed/);
  await assert.rejects(buildPack({read:async()=>{throw Error("missing file");}}),/missing file/);
  await assert.rejects(publish(["--activate","--expected",hash(pack.bytes)],{env,send,build}),/already matches/);
  assert.equal(sent,0);
});

test("reject malformed expectations, extra flags, untrusted endpoints and missing secrets",async()=>{
  let sent=0;
  const send=()=>{sent++;throw Error("unexpected network");};
  for(const args of [["--activate"],["--rollback"],["--rollback","--expected","abc"],
    ["--activate","--expected",expected+"0"],[...activate,"--dry-run"],["--force"]])
    await assert.rejects(publish(args,{env,send,build}),/Usage/);
  for(const url of ["http://traxis-samples.zeadix.com","https://traxis-samples.zeadix.com.fake",
    "https://user@traxis-samples.zeadix.com",env.TRAXIS_SAMPLES_PUBLISHER+"/extra",
    env.TRAXIS_SAMPLES_PUBLISHER+"?q=1","https://traxis.zeadix.com"])
    await assert.rejects(publish(activate,{env:{...env,TRAXIS_SAMPLES_PUBLISHER:url},send,build}),/configuration/);
  for(const token of [undefined,"x".repeat(31),"a".repeat(40)+"\nb"])
    await assert.rejects(publish(rollback,{env:{...env,TRAXIS_SAMPLES_TOKEN:token},send,build}),/configuration/);
  assert.equal(sent,0);
});

test("PUT immutable pack before conditional activation, rollback carries only expected digest",async()=>{
  const calls=[];
  const send=async(url,init)=>{
    calls.push({url,...init});
    return {status:init.method==="PUT"?204:201};
  };
  await publish(activate,{env,send,build});
  await publish(rollback,{env,send,build:()=>assert.fail("rollback built a pack")});
  assert.deepEqual(calls.map(c=>c.method+" "+c.url),[
    "PUT "+env.TRAXIS_SAMPLES_PUBLISHER+"/"+pack.index.key,
    "POST "+env.TRAXIS_SAMPLES_PUBLISHER+"/activate","POST "+env.TRAXIS_SAMPLES_PUBLISHER+"/rollback"
  ]);
  for (const c of calls) {
    assert.equal(c.redirect,"error");
    assert.equal(c.credentials,"omit");
    assert.equal(Number(c.headers["Content-Length"]),Buffer.byteLength(c.body));
    assert.equal(c.headers.Authorization,"Bearer "+env.TRAXIS_SAMPLES_TOKEN);
  }
  assert.equal(calls[0].headers["X-Sha256"],hash(pack.bytes));
  assert.equal(calls[0].body,pack.bytes);
  assert.deepEqual(JSON.parse(calls[1].body),{expected,index:pack.index});
  assert.deepEqual(JSON.parse(calls[2].body),{expected});
});

test("no activation after upload failure, conflicts and redirects are final, never echo token",async()=>{
  for (const [statuses,calls] of [[[500],1],[[301],1],[[201,409],2],[[204,204],2],[[201,201],2]]) {
    let count=0;
    const request=publish(activate,{env,build,send:async()=>({status:statuses[count++]})});
    if(statuses.at(-1)===201) await request;
    else await assert.rejects(request,/rejected/);
    assert.equal(count,calls);
  }
  await assert.rejects(publish(activate,{env,build,send:async()=>{throw Error(env.TRAXIS_SAMPLES_TOKEN);}}),
    error=>!error.message.includes(env.TRAXIS_SAMPLES_TOKEN));
});

test("stream bundles are opt-in, locked and verified before any network write", async()=>{
  const rejected=[];
  await assert.rejects(buildPack({withStreams:true,read:async(name,size)=>{
    if(name.startsWith("stream-")) {
      rejected.push(name);
      return Buffer.alloc(size);
    }
    return readFile(new URL("../apps/web/public/"+name,import.meta.url));
  }}),/verification failed/);
  assert.deepEqual(rejected,["stream-light.xvp"]);
  await assert.rejects(publish(["--with-streams",...rollback]),/entire previous pack/);
  const dry=await publish(["--with-streams","--dry-run"],{build:async opts=>{
    assert.equal(opts.withStreams,true);
    return pack;
  }});
  assert.equal(dry.samples,14);
});

test("revised robot files use the reviewed directory only when explicitly selected",async()=>{
  const attempted=[];
  await assert.rejects(buildPack({withRobots:true,read:async(name,size,base)=>{
    if(name.startsWith("samples/amr/")) {
      attempted.push(name);
      assert.ok(base.endsWith("/.dev-samples/robot-review/"));
      return Buffer.alloc(size);
    }
    return readFile(new URL("../apps/web/public/"+name,import.meta.url));
  }}),/verification failed/);
  assert.deepEqual(attempted,["samples/amr/.build-complete"]);
  await assert.rejects(publish(["--with-robots",...rollback]),/entire previous pack/);
});
