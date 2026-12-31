import {createHash} from 'node:crypto';
import {createReadStream,readFileSync,readdirSync,statSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

export async function manifest(dir,repo,version,notes){
  assert(/^[\w.-]+\/[\w.-]+$/.test(repo)&&!repo.startsWith('OWNER/'),'Configure the official repository');
  assert(/^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(version),'Invalid release version');
  const base='https://github.com/'+repo+'/releases/download/v'+version+'/';
  const platforms={},assets=[];
  for(const name of readdirSync(dir).sort()){
    if(/\.sig$|^(SHA256SUMS|latest.json)$/.test(name))continue;
    const file=join(dir,name);
    assert(statSync(file).isFile() && /^[a-zA-Z0-9_.+-]+$/.test(name),'Invalid asset');
    const hash=createHash('sha256');
    for await(const chunk of createReadStream(file))hash.update(chunk);
    const url=base+encodeURIComponent(name);
    assert(name.startsWith('traxis-desktop-'),'Only desktop assets may be published');
    const kind='desktop';
    assets.push({kind,name,url,bytes:statSync(file).size,sha256:hash.digest('hex')});
    const prefix=name.match(/^traxis-desktop-((?:linux|windows|darwin)-(?:x86_64|aarch64|universal))-/)?.[1];
    assert(prefix&&name.startsWith('traxis-desktop-'+prefix+'-'+version+'.'),'Wrong desktop version');
    const suffix=name.slice(('traxis-desktop-'+prefix+'-'+version+'.').length);
    if(suffix==='portable.zip'&&!prefix.startsWith('linux-'))continue;
    if(suffix==='dmg'&&prefix.startsWith('darwin-'))continue;
    const type=({AppImage:'appimage',deb:'deb',rpm:'rpm',msi:'msi',exe:'nsis','app.tar.gz':'app'})[suffix];
    const signature=readFileSync(file+'.sig','utf8').trim();
    assert(type && signature && !platforms[prefix+'-'+type],'Missing or duplicate signed installer');
    platforms[prefix+'-'+type]={url,signature};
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

export function verifyCoverage(result){
  for(const arch of ['aarch64','x86_64']){
    for(const type of ['deb','rpm','appimage'])assert(result.platforms['linux-'+arch+'-'+type]);
    assert(result.platforms['windows-'+arch+'-nsis']);
  }
  assert(result.platforms['windows-x86_64-msi']);
  for (const arch of ['aarch64','x86_64','universal']){
    const prefix='traxis-desktop-darwin-'+arch+'-'+result.version+'.';
    for(const suffix of ['dmg','portable.zip','app.tar.gz']){
      const name=prefix+suffix;
      assert(result.assets.some(a=>a.name===name),'Missing '+name);
    }
    const update=result.platforms['darwin-'+arch+'-app'];
    const archive=result.assets.find(a=>a.name===prefix+'app.tar.gz');
    assert(update?.signature?.trim() && update.url===archive.url && update.url.endsWith('/'+archive.name),
      'Invalid signed macOS update for '+arch);
  }
}
