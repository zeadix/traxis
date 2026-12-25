// Native host builds. Keep all archive paths absolute across cwd changes.
import {execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync, mkdtempSync, rmSync, existsSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const task=process.argv[2], win=process.platform==='win32';
const env=process.env;
const version=JSON.parse(readFileSync('apps/web/package.json')).version;
const target=resolve(env.CARGO_TARGET_DIR||'target');
const host=execFileSync('rustc',['-vV'],{encoding:'utf8'}).match(/^host: (\S+)/m)[1];
const out=join(target,'packages');
mkdirSync(out,{recursive:true});
const run=(exe,args,cwd='.')=>execFileSync(exe,args,{stdio:'inherit',cwd,shell:win&&exe==='pnpm'});
const build=p=>run('cargo',['build','--release','--locked','-p',p]);
const archive=join(out,'xvdata-'+version+'-'+host+(win?'.zip':'.tar.gz'));
const cli=()=>{
  build('xv-cli');
  run('bash',['packaging/make-cli-archive.sh',host,join(target,'release',win?'xvdata.exe':'xvdata'),version,out]);
};
function verify(){
  run('node',['packaging/check-version.mjs',version]);
  run('node',['--test','packaging/release.test.mjs']);
  if(!existsSync(archive)) cli();
  const smoke=mkdtempSync(join(tmpdir(),'traxis-tools-'));
  try {
    if(win)run('python',['-m','zipfile','-e',archive,smoke]);
    else run('tar',['-xf',archive,'-C',smoke]);
    run('bash',['packaging/smoke-cli.sh',join(smoke,'xvdata-'+version+'-'+host,win?'xvdata.exe':'xvdata'),version]);
  }finally{rmSync(smoke,{recursive:true,force:true});}
}
let built=false;
function viewer(){
  if(!built)run('pnpm',['--dir','apps/web','build']);
  built=true;
}
function web(){
  viewer();
  run('tar',['-czf',join(out,'xvdata-web-'+version+'.tar.gz'),'LICENSE','NOTICE','-C','apps/web/dist','.']);
}
function desktop(){
  viewer();
  const args=['tauri','build',...process.argv.slice(3)];
  if(env.TAURI_SIGNING_PRIVATE_KEY){
    if(!env.TRAXIS_UPDATER_PUBLIC_KEY||!(env.TRAXIS_REPOSITORY||env.TRAXIS_UPDATE_URL))throw Error('Missing updater public key or release source');
    args.push('--config',JSON.stringify({bundle:{createUpdaterArtifacts:true},plugins:{updater:{pubkey:env.TRAXIS_UPDATER_PUBLIC_KEY}}}));
  }
  run('cargo',args,'apps/desktop');
}
function agent(){
  if(process.platform!=='linux')throw Error('Build the edge agent on Linux');
  build('xvp-agent');
  run('bash',['packaging/make-agent.sh',join(target,'release','xvp-agent'),version,host.split('-')[0],out]);
}
function sdk(){
  run('maturin',['build','--release','--locked','-m','crates/xvdata-py/Cargo.toml','-o',out]);
}
const tasks={cli,web,desktop,agent,sdk,verify};
if(task==='all'){
  cli();web();desktop();if(process.platform==='linux')agent();sdk();verify();
}else if(Object.hasOwn(tasks,task))tasks[task]();
else throw Error('Unknown build target');
