import {createHash} from 'node:crypto';
import {createReadStream,readFileSync,readdirSync,statSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {releaseProducts} from './targets.mjs';

export async function manifest(dir,repo,version,notes){
  assert(/^[\w.-]+\/[\w.-]+$/.test(repo)&&!repo.startsWith('OWNER/'),'Configure the official repository');
  assert(/^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(version),'Invalid release version');
  const base='https://github.com/'+repo+'/releases/download/v'+version+'/';
  const platforms={},assets=[];
  const expected=new Map(releaseProducts(version).map(item=>[item.name,item.update]));
  for(const name of readdirSync(dir).sort()){
    if(name==='SHA256SUMS'||name==='latest.json')continue;
    assert(name.startsWith('traxis-desktop-'),'Only desktop assets may be published');
    if(name.endsWith('.sig')){
      assert(expected.get(name.slice(0,-4)),'Unexpected signature '+name);
      continue;
    }
    assert(expected.has(name),'Unexpected desktop package or version '+name);
    const file=join(dir,name);
    assert(statSync(file).isFile() && /^[a-zA-Z0-9_.+-]+$/.test(name),'Invalid asset');
    const hash=createHash('sha256');
    for await(const chunk of createReadStream(file))hash.update(chunk);
    const url=base+encodeURIComponent(name);
    const kind='desktop';
    assets.push({kind,name,url,bytes:statSync(file).size,sha256:hash.digest('hex')});
    const type=expected.get(name);
    if(!type)continue;
    const signature=readFileSync(file+'.sig','utf8').trim();
    assert(signature&&!platforms[type],'Missing or duplicate signed installer');
    platforms[type]={url,signature};
  }
  return {version,notes,pub_date:new Date().toISOString(),platforms,assets};
}
export async function verifyPublished(dir,repo,version){
  const actual=JSON.parse(readFileSync(join(dir,'latest.json'),'utf8'));
  const expected=await manifest(dir,repo,version,actual.notes);
  verifyCoverage(expected);
  assert.equal(actual.version,version);
  assert.equal(typeof actual.systemSigned,'boolean');
  assert.equal(typeof actual.notes,'string');
  assert(Number.isFinite(Date.parse(actual.pub_date)));
  assert.deepEqual(actual.assets,expected.assets,'Published asset list differs from GitHub files');
  assert.deepEqual(actual.platforms,expected.platforms,'Update mappings differ from signed files');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  if(process.argv[2]==='--verify'){
    await verifyPublished(process.argv[3],process.env.GITHUB_REPOSITORY,process.argv[4]);
  } else {
    const [, ,dir,version,notes]=process.argv;
    const result=await manifest(dir,process.env.GITHUB_REPOSITORY,version,readFileSync(notes,'utf8'));
    result.systemSigned=process.env.TRAXIS_UNSIGNED_SYSTEM_VERSION!==version;
    verifyCoverage(result);
    writeFileSync(join(dir,'latest.json'),JSON.stringify(result,null,2));
  }
}

export function verifyCoverage(result,files){
  const required=releaseProducts(result.version);
  const assets=required.map(p=>p.name);
  const updates=required.filter(p=>p.update);
  assert.deepEqual(result.assets.map(a=>a.name).sort(),assets.sort(),'Unexpected desktop asset list');
  assert.deepEqual(Object.keys(result.platforms).sort(),updates.map(p=>p.update).sort(),'Unexpected update targets');
  for(const {update,name} of updates){
    const item=result.platforms[update];
    assert(item.signature&&item.url.endsWith('/'+encodeURIComponent(name)),'Wrong installer for '+update);
  }
  if(files){
    const expected=[...assets,...updates.map(p=>p.name+'.sig'),'latest.json','SHA256SUMS'];
    assert.deepEqual([...files].sort(),expected.sort(),'Unexpected release files');
  }
}
