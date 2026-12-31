import {mkdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {architecture} from '../apps/desktop/scripts/check-products.mjs';

const binary = arch => join('target', arch+'-apple-darwin', 'release', 'xvdata-desktop');

// Use the same raw Mach-O inputs and output directory as Tauri's universal
// build. Let the normal bundler sign, notarize and create updater files.
export function assembleUniversal({run, tauri, config, armSlice, inspect=architecture, mkdir=mkdirSync}) {
  const intel = binary('x86_64');
  const combined = binary('universal');
  const arm = armSlice || binary('aarch64');
  inspect(intel,'darwin-x86_64');
  if (!armSlice) {
    run('rustup',['target','add','aarch64-apple-darwin']);
    tauri(['build','--target','aarch64-apple-darwin','--no-bundle','--config',config]);
  }
  inspect(arm,'darwin-aarch64');
  mkdir(dirname(combined),{recursive:true});
  run('lipo',['-create','-output',combined,arm,intel]);
  inspect(combined,'darwin-universal');
}
