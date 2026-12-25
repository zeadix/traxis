import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = mkdtempSync(join(tmpdir(), 'traxis-index-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const git = (...args) => execFileSync('git', args, { cwd, env });
function add(path) {
  const file = join(cwd, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, 'sample');
  git('add', '-f', '--', path);
}
function check(status) {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('check-index.mjs', import.meta.url))],
    { cwd, env, encoding: 'utf8' });
  assert.equal(result.status, status, result.stderr);
  return result.stderr;
}
try {
  git('init', '-q');
  check(0);
  add('apps/web/src/wasm-pkg/xv_wasm_bg.wasm');
  add('src/file with spaces.ts');
  add('src/recommend.ts');
  check(0);
  const bad = ['src/Recommend.tsx', 'apps/web/public/convert-fixture.mcap', 'apps/web/public/samples/arm/index.bin', 'format/golden/a.xvp', 'tsconfig.tsbuildinfo', 'a/.vite/cache', 'target/debug/a', 'data.MCAP', 'b.bag',
    'ros/data.db3', 'local.xvp', 'unknown/index.bin', 'apps/web/.dev-samples/data.json'];
  for (const file of bad) add(file);
  add('large.dat');
  truncateSync(join(cwd, 'large.dat'), 10 * 1024 * 1024 + 1);
  git('add', 'large.dat');
  truncateSync(join(cwd, 'large.dat'), 0); // Check the staged blob even after a local edit.
  const report = check(1);
  for (const file of [...bad, 'large.dat']) assert.ok(report.includes(JSON.stringify(file)), file);
  git('rm', '--cached', '-q', '-f', '--', ...bad, 'large.dat');
  check(0);
  console.log('OK Git index checks');
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
