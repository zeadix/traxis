import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = mkdtempSync(join(tmpdir(), 'traxis-index-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const git = (...args) => execFileSync('git', args, { cwd, env });
function add(path, contents = 'sample') {
  const file = join(cwd, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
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
  add('tools/agent/service.py');
  add('docs/perf/run/after-session.json', '{"frames": 100}');
  add('apps/web/src/localAssistant.ts');
  add('docs/reference/cli/mcp.md');
  check(0);
  // Cover a forced addition, a renamed transcript, and a working tree
  // that differs from the staged contents in both directions.
  const event = JSON.stringify({ timestamp: 0, type: 'session_meta', payload: { id: 'test-only-value' } });
  const chat = JSON.stringify({ role: 'assistant', content: 'test-only-value' });
  const privatePaths = ['AGENTS', 'agent', 'tools/Agents.override'].map(name => name + '.md');
  privatePaths.push('tools/.editor/sessions/trace', '.editor/archived_sessions/1.jsonl',
    '.editor/auth.json', '.editor/history.jsonl', 'rollout-2000-01-01.jsonl', 'chat-history.jsonl',
    'editor-clipboard-12345678-1234-1234-1234-123456789abc.png', 'private-workspace/config.toml');
  mkdirSync(join(cwd, '.git/info'), { recursive: true });
  appendFileSync(join(cwd, '.git/info/exclude'), '\nprivate-workspace/\n');
  for (const path of privatePaths) add(path);
  add('notes part.txt', event);
  add('output.ndjson', chat);
  writeFileSync(join(cwd, 'notes part.txt'), 'clean');
  writeFileSync(join(cwd, 'src/recommend.ts'), chat);
  const rejected = check(1);
  privatePaths.push('notes part.txt', 'output.ndjson');
  for (const path of privatePaths) assert.ok(rejected.includes(JSON.stringify(path)), path);
  assert.ok(!rejected.includes('test-only-value'));
  assert.ok(!rejected.includes('src/recommend.ts'));
  git('rm', '--cached', '-q', '-f', '--', ...privatePaths);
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
