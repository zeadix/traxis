// Stage immutable artifacts, compare bytes read back from R2, then switch once.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {verifyCoverage} from './manifest.mjs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export async function promote({token,gateway,tag,dir,fetch}){
  const site='https://traxis.zeadix.com';
  assert(token&&/^https:\/\/traxis-publisher\.[\w-]+\.workers\.dev$/.test(gateway));
  const release=JSON.parse(readFileSync(join(dir,'latest.json')));
  verifyCoverage(release);
  assert(tag==='v'+release.version&&/^v\d+\.\d+\.\d+$/.test(tag));
  const hash=b=>createHash('sha256').update(b).digest('hex');
  const remote=name=>site+'/downloads/'+name;
  async function request(path,method='GET',body,headers={}){
    const internal=path.startsWith('/');
    const url=internal?gateway+path:path;
    for(let i=0;i<5;i++){
      let r;
      try{
        r=await fetch(url,{method,body,redirect:'error',signal:AbortSignal.timeout(180000),
          headers:internal?{...headers,Authorization:'Bearer '+token}:headers});
      }catch(e){if(i===4)throw e;}
      if(r?.ok)return r;
      if(r && r.status<500 && r.status!==429)throw Error(method+' '+path+' '+r.status);
      await delay(2000*(i+1));
    }
    throw Error('Failed '+path);
  }
  const files={};
  async function upload(name,bytes){
    const path='/releases/'+tag+'/'+name,sha256=hash(bytes);
    assert(/^[\w.+-]+$/.test(name)&&bytes.length>0);
    await request(path,'PUT',bytes,{'X-Sha256':sha256});
    assert.equal(hash(new Uint8Array(await (await request(path)).arrayBuffer())),sha256,name);
    files[name]={sha256,bytes:bytes.length};
    console.log('Verified',name,bytes.length);
  }
  const stable=site+'/downloads/latest.json';
  const active=await fetch(stable,{redirect:'error',signal:AbortSignal.timeout(30000)});
  assert(active.ok||active.status===404);
  const previous=active.ok?await active.json():null;
  if(previous){
    assert(/^\d+\.\d+\.\d+$/.test(previous.version));
    const before=previous.version.split('.').map(Number);
    const after=release.version.split('.').map(Number);
    const diff=after.map((n,i)=>n-before[i]).find(n=>n!==0)??0;
    assert(diff>=0,'Refusing to promote an older version');
  }
  for(const name of readdirSync(dir))await upload(name,readFileSync(join(dir,name)));
  for(const asset of release.assets){
    assert.equal(files[asset.name].sha256,asset.sha256);
    asset.url=remote(asset.name);
  }
  for(const p of Object.values(release.platforms)){
    const name=p.url.split('/').pop();
    assert(files[name]&&files[name+'.sig']&&p.signature);
    p.url=remote(name);
  }
  for(const os of ['windows-x86_64','windows-aarch64','darwin-x86_64','darwin-aarch64','darwin-universal']){
    assert(files['traxis-desktop-'+os+'-'+release.version+'.portable.zip']);
  }
  if(previous?.version!==release.version){
    await request('/activate','POST',JSON.stringify({...release,files}));
  }
  for(const path of [stable,site+'/updates/latest.json']){
    assert.deepEqual(await (await request(path)).json(),release,'Unexpected public release feed '+path);
  }
  for(const asset of release.assets){
    const response=await request(asset.url,'HEAD');
    assert.equal(Number(response.headers.get('Content-Length')),asset.bytes);
    assert.equal(response.headers.get('ETag'),'"'+asset.sha256+'"');
  }
  await request('/prune','POST',JSON.stringify({version:release.version}));
  console.log('Verified official release',tag);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const {TRAXIS_PUBLISH_TOKEN:token,TRAXIS_PUBLISH_URL:gateway,GITHUB_REF_NAME:tag}=process.env;
  await promote({token,gateway,tag,dir:'dist',fetch:globalThis.fetch});
}
