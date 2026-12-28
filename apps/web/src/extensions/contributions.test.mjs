import test from "node:test";
import assert from "node:assert/strict";
import {parseExtManifest} from "./manifest.ts";
import {isHostMessage,isSandMessage} from "./protocol.ts";
import {readFileSync} from "node:fs";
const parse=contributes=>parseExtManifest({name:"test",version:"1.0.0",engines:">=3.0.0",contributes});
test("valid API 3 manifests round trip",()=>{
  assert.deepEqual(parse({}).contributes,{});
  for(const name of ["workbench","panel","layer","theme","datasource","ulog-source","origin-marker","channel-inspector","map-amap","map-baidu","map-google","map-tianditu"]){
    const file=new URL("../../../../packages/create-xvdata-extension/templates/"+name+"/manifest.json",import.meta.url);
    const manifest=parseExtManifest(JSON.parse(readFileSync(file,"utf8")));
    assert.deepEqual(parseExtManifest(manifest),manifest);
  }
});
test("the sandbox and host only recognize API 3 messages",()=>{
  for(const [accept,kind] of [[isHostMessage,"init"],[isSandMessage,"ready"]]){
    for(const xv of [undefined,1,2,"3",4])assert.equal(accept({xv,kind}),false);
    assert.equal(accept({xv:3,kind}),true);
  }
});
test("require an explicit API 3 engine declaration",()=>{
  const manifest={name:"test",version:"2.0.0"};
  for(const engines of [undefined,null,"","*","2.0.0",">=2.0.0","^2.0.0","2.0.0 || 3.0.0",">=3.1.0","4.0.0"]){
    assert.throws(()=>parseExtManifest({...manifest,engines}),/engines/);
  }
  for(const engines of ["3.0.0","^3.0.0",">=3.0.0","~3.0.0"]){
    assert.equal(parseExtManifest({...manifest,engines}).engines,engines);
  }
});
test("reject missing references, duplicate action IDs and unreserved shortcuts",()=>{
  for(const invalid of [
    {mapProviders:[{id:"unknown"}]}, {mapProviders:[{id:"google",url:"https://example.com"}]},
    {windows:[{panel:"absent"}]}, {commands:[{id:"a"}],exporters:[{id:"a"}]},
    {fileHandlers:[{suffix:".csv",source:"other"}]}, {menus:[{command:"missing",location:"menubar.tools"}]},
    {transforms:[{name:"test"}],decoders:[{id:"test",topic:"*"}]},
    {statusBar:[{command:"missing"}]},{mapLayers:[{id:"a"}],imageOverlays:[{id:"a"}]},
    {layouts:[{panels:[]}]},{keybindings:[{key:"Ctrl+O",command:"open"}],commands:[{id:"open"}]},
    {languages:[{locale:"en",strings:{}}]},{languages:[{locale:"de",strings:{open:{}}}]}
  ])assert.throws(()=>parse(invalid));
});
test("theme values accept light/dark tokens and reject rules or URLs",()=>{
  const theme={id:"sky",title:"Sky",tokens:{"--xv-radius-sm":"4px"}};
  const color={"--xv-accent":"rgb(12, 30, 98)"};
  assert.deepEqual(parse({themes:[{...theme,dark:color}]}).contributes.themes[0].dark,color);
  for(const value of ["red;display:none","url(test)","red}body{"]){
    assert.throws(()=>parse({themes:[{...theme,light:{"--xv-accent":value}}]}));
  }
});

import {matchesListing} from "./manifest.ts";
test("publisher and permissions must match the preview even when a catalog hash is valid",()=>{
  const m={...parse({}), author:"Team A", permissions:["storage","data:read"]};
  assert.ok(matchesListing(m,{author:"Team A",permissions:["data:read","storage"]}));
  for(const listing of [{author:"Other"}, {permissions:[]}, {permissions:["storage","storage"]}, {permissions:"storage"}])
    assert.equal(matchesListing(m,listing),false);
});
