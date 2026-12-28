// Run only against trusted local builds. Extract into a temporary user directory,
// never register an installer, replace an installed app or mount a writable DMG.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {closeSync,existsSync,lstatSync,mkdirSync,mkdtempSync,renameSync,openSync,readFileSync,readSync,readdirSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,join,resolve} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";

const smoke=fileURLToPath(new URL("./smoke.mjs",import.meta.url));
const config=new URL("../src-tauri/tauri.conf.json",import.meta.url);
const matrix=JSON.parse(readFileSync(new URL("../../../packaging/targets.json",import.meta.url))).desktop;
const run=(tool,args,options={})=>execFileSync(tool,args,{stdio:"inherit",timeout:1_200_000,...options});
export function products(platform,version,signed){
  const row=matrix.find(t=>t.platform===platform);
  assert(row,"Unknown desktop platform");
  assert.match(version,/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/);
  const extensions=row.formats.split(",").filter(f=>f!=="app"||signed)
    .map(f=>({app:"app.tar.gz",appimage:"AppImage",nsis:"exe"})[f]??f);
  if(!platform.startsWith("linux-"))extensions.push("portable.zip");
  return extensions.map(ext=>({ext,name:"traxis-desktop-"+platform+"-"+version+"."+ext}));
}

export function architecture(file,platform){
  assert(lstatSync(file).isFile(),"Missing regular executable");
  const [os,arch]=platform.split("-");
  if(os==="darwin"){
    const types=execFileSync("lipo",["-archs",file],{encoding:"utf8"}).trim().split(/\s+/).sort();
    assert.deepEqual(types,arch==="universal"?["arm64","x86_64"]:[arch==="aarch64"?"arm64":"x86_64"]);
    return;
  }
  const fd=openSync(file,"r");
  try{
    const b=Buffer.alloc(64);
    assert.equal(readSync(fd,b,0,64,0),64,"Truncated binary");
    if(os==="linux"){
      assert.equal(b.readUInt32BE(),0x7f454c46,"Not ELF");
      assert.equal(b[4],2,"Expected 64-bit ELF");
      assert.equal(b.readUInt16LE(18),arch==="aarch64"?183:62,"Wrong ELF architecture");
    }else{
      assert.equal(b.toString("ascii",0,2),"MZ");
      assert.equal(readSync(fd,b,0,6,b.readUInt32LE(60)),6,"Missing PE header");
      assert.equal(b.readUInt32LE(),0x4550,"Not PE");
      assert.equal(b.readUInt16LE(4),arch==="aarch64"?0xaa64:0x8664,"Wrong PE architecture");
    }
  }finally{closeSync(fd);}
}

function single(root,match){
  const found=readdirSync(root,{recursive:true}).filter(name=>match(basename(name)));
  assert.equal(found.length,1,"Expected exactly one desktop application");
  return join(root,found[0]);
}

// Only called for our own freshly built disk images. hdiutil asks for the
// embedded MIT licence on stdin even when no terminal is attached.
export function attachImage(file,mount,invoke=run){
  invoke("hdiutil",["attach","-readonly","-nobrowse","-mountpoint",mount,file],
    {stdio:["pipe","inherit","inherit"],input:"Y\n"});
}

// WiX stores the main executable as "Path" in the embedded app.cab.
// Extract without running MSI actions or invoking an interactive installer.
export function extractMsi(file,root,tool="7z.exe"){
  const cab=join(root,"app.cab"),payload=join(root,"Path");
  run(tool,["x","-tCompound","-y","-o"+root,file,"app.cab"]);
  assert(lstatSync(cab).isFile());
  run(tool,["x","-tCab","-y","-o"+root,cab,"Path"]);
  assert(lstatSync(payload).isFile());
  const exe=join(root,"xvdata-desktop.exe");
  renameSync(payload,exe);
  return exe;
}

export function unpack(file,ext,root){
  mkdirSync(root);
  if(ext==="deb"||ext==="rpm"){
    if(ext==="deb")run("dpkg-deb",["-x",file,root]);
    else {
      // cpio can exit at the trailer before rpm2cpio writes the final padding.
      // Finish the conversion first and check both commands independently.
      const archive=join(root,"payload.cpio");
      const fd=openSync(archive,"wx");
      try{
        try{run("rpm2cpio",[file],{stdio:["ignore",fd,"inherit"]});}
        catch(error){
          if(error.code!=="ENOENT")throw error;
          run("7z",["x","-so",file],{stdio:["ignore",fd,"inherit"]});
        }
      }finally{closeSync(fd);}
      run("cpio",["-idm","--no-absolute-filenames","-F",archive],{cwd:root});
      rmSync(archive);
    }
    return join(root,"usr","bin","xvdata-desktop");
  }
  if(process.platform==="win32"){
    if(ext==="msi")return extractMsi(file,root);
    run("7z.exe",["x","-y","-o"+root,file]);
    return single(root,n=>n.toLowerCase()==="xvdata-desktop.exe");
  }
  assert.equal(process.platform,"darwin");
  if(ext==="dmg"){
    const mount=join(root,"volume");
    mkdirSync(mount);
    attachImage(file,mount);
    try{
      const apps=readdirSync(mount).filter(n=>n.endsWith(".app"));
      assert.equal(apps.length,1);
      run("ditto",[join(mount,apps[0]),join(root,apps[0])]);
    }finally{run("hdiutil",["detach",mount]);}
  }else if(ext==="portable.zip")run("ditto",["-x","-k",file,root]);
  else run("tar",["xzf",file,"-C",root]);
  const app=single(root,n=>n.endsWith(".app"));
  const bin=execFileSync("plutil",["-extract","CFBundleExecutable","raw","-o","-",join(app,"Contents","Info.plist")],
    {encoding:"utf8"}).trim();
  assert.equal(basename(bin),bin);
  return join(app,"Contents","MacOS",bin);
}

function main(){
  const [platform,dir="out",mode]=process.argv.slice(2);
  const host=process.platform==="win32"?"windows":process.platform;
  assert.equal(platform?.split("-")[0],host,"Run on the target OS");
  const {version}=JSON.parse(readFileSync(config));
  const items=products(platform,version,mode==="--signed");
  for(const {name} of items){
    const file=resolve(dir,name);
    assert(existsSync(file)&&lstatSync(file).isFile()&&lstatSync(file).size>0,"Missing "+name);
  }
  for(const {name,ext} of items){
    console.log("Checking",name);
    const file=resolve(dir,name);
    if(ext==="AppImage"){
      architecture(file,platform);
      run("bash",[smoke.replace(/\.mjs$/,".sh"),file]);
      continue;
    }
    const workspace=mkdtempSync(join(tmpdir(),"traxis installer "));
    try{
      const executable=unpack(file,ext,join(workspace,"payload"));
      architecture(executable,platform);
      run(process.execPath,[smoke,executable]);
    }finally{rmSync(workspace,{recursive:true,force:true,maxRetries:8,retryDelay:250});}
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main();
