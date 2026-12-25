import {execFileSync} from 'node:child_process';
import {mkdirSync,readdirSync,copyFileSync,existsSync,writeFileSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';

const env=process.env;
const [target,platform,formats]=process.argv.slice(2);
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
execFileSync('cargo',['tauri','build','--target',target,'--bundles',formats,'--config',tmp],{cwd:'apps/desktop',stdio:'inherit',env});
const base=join('target',target,'release','bundle');
const files=readdirSync(base,{recursive:true}).map(f=>join(base,f));
mkdirSync('out',{recursive:true});
for(const format of formats.split(',')){
  if(format==='app'&&!signed)continue;
  const suffix=({app:'app.tar.gz',nsis:'exe',appimage:'AppImage'})[format]||format;
  const file=files.find(f=>f.endsWith('.'+suffix)&&(!f.endsWith('.exe')||f.endsWith('-setup.exe')));
  assert(file,'Missing installer '+format);
  const out='out/traxis-desktop-'+platform+'-'+version+'.'+suffix;
  copyFileSync(file,out);
  if(signed&&format!=='dmg'){
    if(!existsSync(file+'.sig'))execFileSync('cargo',['tauri','signer','sign',resolve(file)],{stdio:'inherit'});
    copyFileSync(file+'.sig',out+'.sig');
  }
}

const portable='out/traxis-desktop-'+platform+'-'+version+'.portable.zip';
if(platform.startsWith('windows')){
  execFileSync('python',['-m','zipfile','-c',portable,join('target',target,'release','xvdata-desktop.exe'),'LICENSE','NOTICE'],{stdio:'inherit'});
}else if(platform.startsWith('darwin')){
  const app=files.find(f=>f.endsWith('.app'));
  assert(app,'Missing macOS application bundle');
  execFileSync('ditto',['-c','-k','--keepParent',app,portable],{stdio:'inherit'});
}
