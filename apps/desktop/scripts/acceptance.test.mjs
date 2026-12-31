import assert from "node:assert/strict";
import {test} from "node:test";
import {createHash} from "node:crypto";
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {architecture,attachImage,extractMsi,products,unpack} from "./check-products.mjs";
import {activate,candidate} from "./update-drill.mjs";

function workspace(t){
  const root=mkdtempSync(join(tmpdir(),"traxis rehearsal "));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}

test("all desktop runners check each supported format, signed apps include updater archives",()=>{
  const formats=(platform,signed=true)=>products(platform,"1.0.0",signed).map(p=>p.ext).sort();
  assert.deepEqual(formats("darwin-x86_64"),["app.tar.gz","dmg","portable.zip"]);
  assert.deepEqual(formats("darwin-x86_64",false),["dmg","portable.zip"]);
  for(const arch of ["x86_64","aarch64"]){
    assert.deepEqual(formats("linux-"+arch),["AppImage","deb","rpm"]);
    assert.deepEqual(formats("windows-"+arch),arch==="aarch64"?["exe","portable.zip"]:["exe","msi","portable.zip"]);
  }
  for(const platform of ["darwin-aarch64","darwin-universal","unknown"]){
    assert.throws(()=>formats(platform),/Unknown desktop platform/);
    assert.throws(()=>architecture("fixture",platform),/Unknown desktop platform/);
  }
});

test("macOS Intel packages reject ARM and dual-architecture executables",{skip:process.platform==="win32"},t=>{
  const root=workspace(t),previous=process.env.PATH;
  process.env.PATH=root+":"+previous;
  t.after(()=>{process.env.PATH=previous;});
  writeFileSync(join(root,"lipo"),'#!/bin/sh\ntest "$1" = "-archs" && cat "$2"\n',{mode:0o755});
  const payload=join(root,"payload");
  writeFileSync(payload,"x86_64");
  architecture(payload,"darwin-x86_64");
  for(const arch of ["arm64","arm64 x86_64"]){
    writeFileSync(payload,arch);
    assert.throws(()=>architecture(payload,"darwin-x86_64"),assert.AssertionError);
  }
});

test("mount our own DMG read-only with noninteractive MIT confirmation",()=>{
  let calls=0;
  attachImage("our build.dmg","temporary volume",(tool,args,options)=>{
    calls++;
    assert.equal(tool,"hdiutil");
    assert.deepEqual(args,["attach","-readonly","-nobrowse","-mountpoint","temporary volume","our build.dmg"]);
    assert.equal(options.stdio[0],"pipe");
    assert.equal(options.input,"Y\n");
  });
  assert.equal(calls,1);
  assert.throws(()=>attachImage("bad.dmg","volume",()=>{throw Error("invalid image");}),/invalid image/);
});

test("RPM extraction checks the archive reader exit status",{skip:process.platform!=="linux"},t=>{
  const root=workspace(t),previous=process.env.PATH;
  process.env.PATH=root+":"+previous;
  t.after(()=>{process.env.PATH=previous;});
  const tool=(name,body)=>writeFileSync(join(root,name),"#!/bin/sh\nset -eu\n"+body+"\n",{mode:0o755});
  tool("bsdtar",'test "$1" = "-xf" && test "$2" = "file.rpm" && test "$3" = "-C" && test -d "$4"');
  const dest=join(root,"temporary payload");
  assert.equal(unpack("file.rpm","rpm",dest),join(dest,"usr/bin/xvdata-desktop"));
  tool("bsdtar","exit 12");
  assert.throws(()=>unpack("bad.rpm","rpm",join(root,"bad")),e=>e.status===12);
});

test("MSI acceptance inspects the embedded cabinet and rejects a missing application",{skip:process.platform==="win32"},t=>{
  const root=workspace(t),tool=join(root,"test extractor");
  writeFileSync(tool,'#!/bin/sh\nset -eu\ncd "${4#-o}"\ncase "$2:$6" in -tCompound:app.cab) touch app.cab;; -tCab:Path) test -f "$5" && echo application > Path;; *) exit 1;; esac\n',{mode:0o755});
  assert.equal(readFileSync(extractMsi("build.msi",root,tool),"utf8"),"application\n");
  writeFileSync(tool,"#!/bin/sh\nexit 0\n");
  assert.throws(()=>extractMsi("empty.msi",root,tool),/ENOENT/);
});

test("reject truncated and swapped architectures before running a package",t=>{
  const file=join(workspace(t),"payload"), b=Buffer.alloc(128);
  writeFileSync(file,"");
  assert.throws(()=>architecture(file,"windows-x86_64"));
  b.write("MZ");b.writeUInt32LE(64,60);b.writeUInt32LE(0x4550,64);b.writeUInt16LE(0xaa64,68);
  writeFileSync(file,b);
  architecture(file,"windows-aarch64");
  assert.throws(()=>architecture(file,"windows-x86_64"));
  b.writeUInt32BE(0x7f454c46);b[4]=2;b.writeUInt16LE(62,18);
  writeFileSync(file,b);
  architecture(file,"linux-x86_64");
  assert.throws(()=>architecture(file,"linux-aarch64"));
});

test("offline update restores the previous payload after incomplete staging or a failed health check",t=>{
  const root=workspace(t),dir=name=>join(root,name), live=dir("active"),stage=dir("stage");
  mkdirSync(live);
  const read=()=>readFileSync(join(live,"app"),"utf8");
  writeFileSync(join(live,"app"),"old");
  assert.throws(()=>activate(root,()=>assert.fail()));
  assert.equal(read(),"old");
  mkdirSync(stage);writeFileSync(join(stage,"app"),"new");
  assert.throws(()=>activate(root,()=>{assert.equal(read(),"new");throw Error("unhealthy");}),/unhealthy/);
  assert.equal(read(),"old");
  activate(root,()=>assert.equal(read(),"new"));
  assert.equal(existsSync(dir("backup")),false);
});

test("offline update rejects changed bytes, missing signatures, ambiguous assets and unrelated URLs",t=>{
  const root=workspace(t),name="traxis-desktop-linux-x86_64-1.0.0.deb";
  const asset={url:"https://example.invalid/"+name,name,sha256:createHash("sha256").update("payload").digest("hex")};
  const file=join(root,name);
  const stage=(assets=[asset],url=asset.url,signature="placeholder")=>{
    writeFileSync(join(root,"latest.json"),JSON.stringify({version:"1.0.0",assets,
      platforms:{"linux-x86_64-deb":{url,signature}}}));
    return candidate(root);
  };
  writeFileSync(file,"payload");
  assert.equal(stage(),file);
  assert.throws(()=>stage([]));
  assert.throws(()=>stage([asset,asset]));
  assert.throws(()=>stage([asset],"other"));
  assert.throws(()=>stage([asset],asset.url,""));
  writeFileSync(file,"truncated");
  assert.throws(()=>stage(),/digest/);
});
