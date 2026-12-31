import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {manifest,verifyCoverage,verifyPublished} from './manifest.mjs';
import {promote} from './promote.mjs';

test('Package managers declare MIT and WinGet points at the matching release license',()=>{
  const dir=mkdtempSync(join(tmpdir(),'traxis-managers-'));
  try {
    for(const name of ['update-manifests.mjs','aur','homebrew','winget']){
      cpSync(new URL(name,import.meta.url),join(dir,name),{recursive:true});
    }
    const sums=join(dir,'SHA256SUMS');
    const files=[
      ...['aarch64-apple-darwin','x86_64-apple-darwin','x86_64-unknown-linux-musl'].map(target=>'xvdata-0.2.0-'+target+'.tar.gz'),
      'traxis-desktop-windows-x86_64-0.2.0.msi','traxis-desktop-windows-x86_64-0.2.0.exe',
    ];
    writeFileSync(sums,files.map(name=>'a'.repeat(64)+'  '+name).join('\n'));
    execFileSync(process.execPath,[join(dir,'update-manifests.mjs'),'0.2.0','--repo','test/traxis','--sums',sums]);
    const read=name=>readFileSync(join(dir,'generated',name),'utf8');
    assert.match(read('homebrew/xvdata.rb'),/^  license "MIT"$/m);
    assert.match(read('aur/PKGBUILD'),/^license=\('MIT'\)$/m);
    for(const name of ['xvdata.xvdata','xvdata.xvdata.locale.en-US']){
      const yaml=read('winget/'+name+'.yaml');
      assert.match(yaml,/^License: MIT$/m);
      assert.ok(yaml.includes('LicenseUrl: https://github.com/test/traxis/blob/v0.2.0/LICENSE\n'));
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('Signed manifest selects architecture AND installer and refuses missing signatures',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'traxis-test-'));
  const make=()=>manifest(dir,'test/traxis','0.2.0','test');
  try {
    await assert.rejects(manifest(dir,'OWNER/traxis','0.2.0',''));
    for (const ext of ['msi','exe']){
      const file=join(dir,'traxis-desktop-windows-x86_64-0.2.0.'+ext);
      writeFileSync(file,ext);
      await assert.rejects(make());
      writeFileSync(file+'.sig','fixture-'+ext);
    }
    const {platforms,assets}=await make();
    assert.equal(platforms['windows-x86_64-nsis'].signature,'fixture-exe');
    assert.ok(platforms['windows-x86_64-msi'].url.endsWith('.msi'));
    assert.equal(assets.length,2);
    assert.equal(assets[0].sha256.length,64);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('Stable and Beta have complete, format-specific updates for all seven desktop targets',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'traxis-release-'));
  try {
    const version='0.3.0-beta.1';
    for(const platform of ['linux-x86_64','linux-aarch64','windows-x86_64','windows-aarch64','darwin-universal','darwin-x86_64','darwin-aarch64']){
      const formats=platform.startsWith('linux')?['deb','rpm','AppImage']:
        platform.startsWith('darwin')?['dmg','app.tar.gz']:platform==='windows-x86_64'?['msi','exe']:['exe'];
      for (const ext of formats){
        const name='traxis-desktop-'+platform+'-'+version+'.'+ext;
        writeFileSync(join(dir,name),'fixture');
        if(ext!=='dmg')writeFileSync(join(dir,name+'.sig'),'fixture-'+ext);
      }
    }
    for(const platform of ['windows-x86_64','windows-aarch64','darwin-aarch64','darwin-x86_64','darwin-universal']){
      writeFileSync(join(dir,'traxis-desktop-'+platform+'-'+version+'.portable.zip'),'portable');
    }
    const result=await manifest(dir,'test/traxis',version,'beta');
    verifyCoverage(result);
    assert.equal(Object.keys(result.platforms).length,12);
    assert.equal(result.assets.length,20);
    for(const suffix of ['dmg','portable.zip','app.tar.gz']){
      const name='traxis-desktop-darwin-aarch64-'+version+'.'+suffix;
      assert.throws(()=>verifyCoverage({...result,assets:result.assets.filter(a=>a.name!==name)}),/Missing .*darwin-aarch64/);
    }
    for(const invalid of [undefined,{...result.platforms['darwin-aarch64-app'],signature:' '},
      result.platforms['darwin-x86_64-app'],result.platforms['darwin-universal-app']]){
      const platforms={...result.platforms,'darwin-aarch64-app':invalid};
      assert.throws(()=>verifyCoverage({...result,platforms}),/Invalid signed macOS update for aarch64/);
    }
    assert.match(result.platforms['linux-aarch64-appimage'].url,/v0\.3\.0-beta\.1\/.*\.AppImage$/);
    delete result.platforms['linux-aarch64-deb'];
    assert.throws(()=>verifyCoverage(result));
    await assert.rejects(manifest(dir,'test/traxis','0.2.0',''));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('Release only accepts desktop files and never publishes a separate web archive', async()=>{
  const dir=mkdtempSync(join(tmpdir(),'traxis-desktop-'));
  try {
    for(const extra of ['xvdata-web-0.2.0.tar.gz','agent.deb','traxis.whl','other.zip']){
      const file=join(dir,extra);
      writeFileSync(file,'unexpected');
      await assert.rejects(manifest(dir,'test/traxis','0.2.0',''),/Only desktop/);
      rmSync(file);
    }
    const workflow=readFileSync(new URL('../.github/workflows/release.yml',import.meta.url),'utf8');
    assert.doesNotMatch(workflow,/docker|ghcr\.io|packages: write|traxis-online|xvdata-web/i);
    assert.match(workflow,/verify-update -- dist/);
    assert.match(workflow,/pattern: xvdata-desktop-\*/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('A failed promotion resumes with identical bytes, no second activation, and no early pruning',async()=>{
  const repo='test/traxis',version='1.2.3',tag='v'+version;
  const dir=mkdtempSync(join(tmpdir(),'traxis-recovery-'));
  try {
    const matrix=JSON.parse(readFileSync(new URL('targets.json',import.meta.url),'utf8')).desktop;
    for(const {platform,formats} of matrix){
      const prefix='traxis-desktop-'+platform+'-'+version+'.';
      if(!platform.startsWith('linux'))writeFileSync(join(dir,prefix+'portable.zip'),'portable');
      for(const fmt of formats.split(',')){
        const name=prefix+({appimage:'AppImage',app:'app.tar.gz',nsis:'exe'}[fmt]??fmt);
        writeFileSync(join(dir,name),name);
        if(fmt!=='dmg')writeFileSync(join(dir,name+'.sig'),'sig-'+name);
      }
    }
    const source={...await manifest(dir,repo,version,'notes'),systemSigned:false};
    const writeIndex=data=>writeFileSync(join(dir,'latest.json'),JSON.stringify(data));
    writeIndex(source);
    await verifyPublished(dir,repo,version);
    const swapped=structuredClone(source);
    swapped.platforms['linux-aarch64-deb']=swapped.platforms['linux-x86_64-deb'];
    writeIndex(swapped);
    await assert.rejects(verifyPublished(dir,repo,version),/Update mappings/);
    writeIndex({...source,assets:source.assets.slice(1)});
    await assert.rejects(verifyPublished(dir,repo,version),/asset list/);
    writeIndex(source);

    const gateway='https://traxis-publisher.test.workers.dev';
    const storage=new Map();
    let current={version:'1.0.0'},interrupted=true,activations=0,pruned=0,puts=0;
    const fetch=async(url,{method,body,headers})=>{
      const path=new URL(url).pathname;
      if(url.startsWith(gateway)){
        assert.equal(headers.Authorization,'Bearer fixture');
        if(path==='/activate'){
          activations++;
          const {files,...feed}=JSON.parse(body);
          assert.equal(Object.keys(files).length,storage.size);
          current=feed;
        }else if(path==='/prune'){
          pruned++;
        }else if(method==='PUT'){
          puts++;
          if(storage.has(path))assert.deepEqual(storage.get(path),body);
          storage.set(path,body);
        }else{
          return new Response(storage.get(path));
        }
        return new Response(null,{status:204});
      }
      assert.equal(headers?.Authorization,undefined);
      if(path==='/downloads/latest.json')return Response.json(current);
      if(path==='/updates/latest.json')return Response.json(interrupted?{...current,platforms:{}}:current);
      const asset=current.assets.find(a=>a.url===url);
      assert.equal(method,'HEAD');
      return new Response(null,{headers:{'Content-Length':String(asset.bytes),'ETag':'"'+asset.sha256+'"'}});
    };
    const attempt=()=>promote({tag,gateway,token:'fixture',dir,fetch});
    await assert.rejects(attempt(),/Unexpected public release feed/);
    assert.equal(activations,1);
    assert.equal(pruned,0);
    interrupted=false;
    await attempt();
    assert.equal(activations,1);
    assert.equal(pruned,1);
    current={version:'1.3.0'};
    const before=puts;
    await assert.rejects(attempt(),/older version/);
    assert.equal(puts,before);
    assert.equal(pruned,1);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('Universal packaging reuses both native binaries and checks each architecture before signing',async()=>{
  const {assembleUniversal}=await import('./universal.mjs');
  const merged=join('target','universal-apple-darwin','release','xvdata-desktop');
  const intel=join('target','x86_64-apple-darwin','release','xvdata-desktop');
  for(const shared of [true,false]){
    const arm=shared?join(tmpdir(),'verified-arm64','xvdata-desktop')
      :join('target','aarch64-apple-darwin','release','xvdata-desktop');
    const commands=[];
    const tools={config:'fixture.json',armSlice:shared?arm:undefined,mkdir(){},
      inspect:(file,kind)=>commands.push([kind,file]),
      run:(tool,args)=>commands.push([tool,...args]),tauri:args=>commands.push(['tauri',...args])};
    assembleUniversal(tools);
    assert.deepEqual(commands,[
      ['darwin-x86_64',intel],
      ...(shared ? [] : [
        ['rustup','target','add','aarch64-apple-darwin'],
        ['tauri','build','--target','aarch64-apple-darwin','--no-bundle','--config','fixture.json'],
      ]),
      ['darwin-aarch64',arm],
      ['lipo','-create','-output',merged,arm,intel],
      ['darwin-universal',merged],
    ]);
    assert.throws(()=>assembleUniversal({...tools,inspect(){throw Error('bad slice');}}),/bad slice/);
  }
});
