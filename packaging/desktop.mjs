import {execFileSync} from 'node:child_process';
import {mkdirSync,readdirSync,copyFileSync,existsSync,writeFileSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {desktopTargets,products} from './targets.mjs';

const env=process.env;
const [target,platform,formats]=process.argv.slice(2);
assert(process.argv.length===5&&desktopTargets.some(t=>t.target===target&&t.platform===platform&&t.formats===formats),
  'Unknown desktop target or formats');
const output='out';
const cli=fileURLToPath(import.meta.resolve('@tauri-apps/cli/tauri.js'));
const tauri=args=>execFileSync(process.execPath,[cli,...args],{cwd:'apps/desktop',stdio:'inherit',env});
const version=JSON.parse(readFileSync('apps/desktop/src-tauri/tauri.conf.json')).version;
const signed=!!env.TAURI_SIGNING_PRIVATE_KEY;
if(env.PUBLISH==='true'){
  assert(signed&&env.TRAXIS_UPDATER_PUBLIC_KEY&&env.TRAXIS_REPOSITORY,'Missing update signing credentials');
  const exception=env.TRAXIS_UNSIGNED_SYSTEM_VERSION===version;
  if(exception&&platform.startsWith('darwin'))env.APPLE_SIGNING_IDENTITY='-';
  if(!exception&&platform.startsWith('darwin'))for(const k of ['APPLE_CERTIFICATE','APPLE_CERTIFICATE_PASSWORD','APPLE_SIGNING_IDENTITY','APPLE_ID','APPLE_PASSWORD','APPLE_TEAM_ID'])assert(env[k],k);
  if(!exception&&platform.startsWith('windows'))assert(env.WINDOWS_THUMBPRINT,'Missing Windows certificate');
}
for(const k of Object.keys(env))if(k.startsWith('APPLE_')&&!env[k])delete env[k];
const config={bundle:{createUpdaterArtifacts:signed}};
if(signed)config.plugins={updater:{pubkey:env.TRAXIS_UPDATER_PUBLIC_KEY}};
if(env.WINDOWS_THUMBPRINT)config.bundle.windows={
  certificateThumbprint:env.WINDOWS_THUMBPRINT,digestAlgorithm:'sha256',timestampUrl:'http://timestamp.digicert.com',
};
const tmp=resolve('target/traxis-ci.json');
mkdirSync('target',{recursive:true});
writeFileSync(tmp,JSON.stringify(config));
tauri(['build','--target',target,'--bundles',formats,'--config',tmp]);
const base=join('target',target,'release','bundle');
const files=readdirSync(base,{recursive:true}).map(f=>join(base,f));
mkdirSync(output,{recursive:true});
for(const {name,ext:suffix,update} of products(platform,version,signed)){
  if(suffix==='portable.zip')continue;
  const file=files.find(f=>f.endsWith('.'+suffix)&&(!f.endsWith('.exe')||f.endsWith('-setup.exe')));
  assert(file,'Missing installer '+suffix);
  const out=join(output,name);
  copyFileSync(file,out);
  if(update){
    if(!existsSync(file+'.sig'))tauri(['signer','sign',resolve(file)]);
    copyFileSync(file+'.sig',out+'.sig');
  }
}

const portable=output+'/traxis-desktop-'+platform+'-'+version+'.portable.zip';
if(platform.startsWith('windows')){
  execFileSync('python',['-m','zipfile','-c',portable,join('target',target,'release','xvdata-desktop.exe'),'LICENSE','NOTICE'],{stdio:'inherit'});
}else if(platform.startsWith('darwin')){
  const app=files.find(f=>f.endsWith('.app'));
  assert(app,'Missing macOS application bundle');
  execFileSync('ditto',['-c','-k','--keepParent',app,portable],{stdio:'inherit'});
}
