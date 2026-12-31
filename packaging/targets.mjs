import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

export const desktopTargets=JSON.parse(readFileSync(new URL('./targets.json',import.meta.url))).desktop;

// Keep build, installer checks and update feeds on the same set of filenames.
export function products(platform,version,signed){
  const row=desktopTargets.find(t=>t.platform===platform);
  assert(row,'Unknown desktop platform');
  assert.match(version,/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/);
  const formats=row.formats.split(',').filter(f=>f!=='app'||signed);
  if(!platform.startsWith('linux-'))formats.push('portable.zip');
  return formats.map(format=>{
    const ext=({app:'app.tar.gz',appimage:'AppImage',nsis:'exe'})[format]??format;
    const name='traxis-desktop-'+platform+'-'+version+'.'+ext;
    const update=signed&&format!=='dmg'&&format!=='portable.zip'?platform+'-'+format:null;
    return {ext,name,update};
  });
}

export function releaseProducts(version){
  return desktopTargets.flatMap(({platform})=>products(platform,version,true));
}
