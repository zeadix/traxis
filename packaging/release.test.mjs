import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {manifest,verifyCoverage} from './manifest.mjs';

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
    writeFileSync(join(dir,'traxis-desktop-windows-x86_64-'+version+'.portable.zip'),'portable');
    const result=await manifest(dir,'test/traxis',version,'beta');
    verifyCoverage(result);
    assert.equal(Object.keys(result.platforms).length,12);
    assert.equal(result.assets.length,16);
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
