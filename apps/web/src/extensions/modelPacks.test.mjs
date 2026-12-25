import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {modelPackages} from "../../../../registry/models.mjs";
import {zipStore,sha256Hex} from "../../../../tools/xvext.mjs";
import {parseExtManifest} from "./manifest.ts";
import {checkModelArchive, MODEL_PACK_LIMIT, parseModelSpecs} from "./modelManifest.ts";
import {unzipAll,readBounded} from "./zipStore.ts";

const packs = modelPackages();
const base = packs[0].manifest;
const model = base.contributes.models[0];

test("all model packs match registry and CLI, contain no executable resources and have distinct geometry", async()=>{
  const dir = new URL("../../public/registry/",import.meta.url);
  const {extensions} = JSON.parse(readFileSync(new URL("registry.json",dir)));
  const ids = new Set(), designs = new Set();
  assert.equal(packs.length,11);
  assert.equal(extensions.filter(e=>e.models).length,packs.length);
  for (const {bytes,manifest} of packs) {
    const record=extensions.find(e=>e.name===manifest.name);
    assert.equal(record.titles.split("|").filter(Boolean).length,5);
    assert.equal(record.bytes,bytes.length);
    assert.equal(record.sha256,sha256Hex(bytes));
    assert.deepEqual(readFileSync(new URL(record.url,dir)),bytes);
    const files=await unzipAll(bytes);
    checkModelArchive(files,bytes.length);
    const parsed=parseExtManifest(JSON.parse(files.get("manifest.json").toString()));
    assert.deepEqual(parsed.permissions,[]);
    assert.deepEqual(parsed.hosts,[]);
    assert.equal(parsed.entry,"");
    assert.deepEqual(parseExtManifest(parsed),parsed);
    assert.deepEqual(parsed.contributes.models,record.models);
    for (const m of record.models) {
      assert.ok(!ids.has(m.id)); ids.add(m.id);
      const key=[m.shape,m.kit].join("/");
      assert.ok(!designs.has(key)); designs.add(key);
    }
  }
  assert.equal(ids.size,12);
});

test("models reject scripts, executable contributions, privileges and unexpected files",()=>{
  for (const patch of [
    {permissions:["network"]}, {entry:"main.js"}, {hosts:["https://example.org"]},
    {contributes:{models:[model],layers:[{name:"a"}]}}, {contributes:{}},
  ]) assert.throws(()=>parseExtManifest({...base,...patch}));
  const files=new Map([["manifest.json",new Uint8Array(10)]]);
  assert.throws(()=>checkModelArchive(files,MODEL_PACK_LIMIT+1));
  for(const path of ["main.js","test.svg","a/model.glb"]) {
    assert.throws(()=>checkModelArchive(new Map([...files,[path,new Uint8Array([1])]]),100));
  }
});

test("untrusted model definitions are bounded, portable and data only",()=>{
  for(const bad of [[],[model,model],Array(33).fill(model),[null]]) assert.throws(()=>parseModelSpecs(bad));
  for(const patch of [
    {color:"red"}, {kit:"script"}, {id:"../thing"}, {shape:"car"}, {category:"toString"},
    {category:"robot"}, {name:"<svg />"}, {url:"https://example.org"}, {pack:"other"}, {size:[1,2]},
    {size:[0,1,1]}, {size:[Infinity,1,2]}, {joints:["j","j"]}, {joints:Array(129).fill("j")},
  ]) assert.throws(()=>parseModelSpecs([{...model,...patch}]));
});

test("reject duplicate and traversing paths, oversized streams and declared ZIP expansion",async()=>{
  const item=["manifest.json",Buffer.from("{}")];
  await assert.rejects(unzipAll(zipStore([item,item])));
  await assert.rejects(unzipAll(zipStore([["../x",Buffer.from("x")]])));
  const archive=zipStore([item]);
  archive.writeUInt32LE(0x7fffffff,archive.indexOf(Buffer.from([80,75,1,2]))+24);
  await assert.rejects(unzipAll(archive));
  await assert.rejects(readBounded(new Blob(["1234"]).stream(),3));
  assert.deepEqual(await readBounded(new Blob(["1234"]).stream(),4),new Uint8Array(Buffer.from("1234")));
});
