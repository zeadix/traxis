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
    const kind=name.startsWith('traxis-desktop-')?'desktop':name.startsWith('traxis-agent-')?'agent':name.endsWith('.whl')?'sdk':name.startsWith('xvdata-web-')?'web':'cli';
    assets.push({kind,name,url,bytes:statSync(file).size,sha256:hash.digest('hex')});
    if(kind!=='desktop')continue;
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
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [, ,dir,version,notes]=process.argv;
  const result=await manifest(dir,process.env.GITHUB_REPOSITORY,version,readFileSync(notes,'utf8'));
  result.systemSigned=process.env.TRAXIS_UNSIGNED_SYSTEM_VERSION!==version;
  verifyCoverage(result);
  writeFileSync(join(dir,'latest.json'),JSON.stringify(result,null,2));
}

export function verifyCoverage(result){
  for(const arch of ['aarch64','x86_64']){
    for(const type of ['deb','rpm','appimage'])assert(result.platforms['linux-'+arch+'-'+type]);
    assert(result.platforms['darwin-'+arch+'-app']);
    assert(result.platforms['windows-'+arch+'-nsis']);
  }
  assert(result.platforms['windows-x86_64-msi']);
  assert(result.platforms['darwin-universal-app']);
  for (const arch of ['aarch64','x86_64','universal']){
    const dmg='traxis-desktop-darwin-'+arch+'-'+result.version+'.dmg';
    assert(result.assets.some(a=>a.name===dmg),'Missing '+dmg);
  }
}
