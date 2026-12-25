// Inspect the index, including forced additions and partially staged files.
// CI runs the same check after checkout, without needing the parent commit.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const maxBytes = 10 * 1024 * 1024;
const git = (args, input) => execFileSync('git', args, { input, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const entries = git(['ls-files', '--stage', '-z']).split('\0').filter(Boolean).map(line => {
  const tab = line.indexOf('\t');
  const [mode, oid] = line.slice(0, tab).split(' ');
  return { mode, oid, path: line.slice(tab + 1) };
}).filter(entry => entry.mode !== '160000'); // submodule commits are not blobs

const sizes = git(['cat-file', '--batch-check=%(objectsize)'],
  entries.map(e => e.oid + '\n').join('')).split('\n');

const cache = /(^|\/)(node_modules|target|dist|\.cache|\.vite|__pycache__|coverage|playwright-report|test-results)(\/|$)|\.(tsbuildinfo|log|tmp|swp|pyc|partial)$|(^|\/)\.DS_Store$|^docs\/design\/shots\/u9\//i;
const privateDir = /(^|\/)(\.dev-samples|shili-[^/]*|[^/]+\.xvp)\//i;
const instructions = /(^|\/)agents?(\.(override|local))?\.md$/i;
const sessionDir = /(^|\/)\.[^/]+\/((archived_)?sessions\/|history\.jsonl$|auth\.json$)/i;
const sessionFile = /(^|\/)(rollout-[^/]+\.jsonl|chat-history\.jsonl|[^/]+-clipboard-[\da-f-]{36}\.png)$/i;

// Respect checkout-specific exclusions even for git add -f. Do not inherit
// arbitrary global ignore rules from the developer's editor or operating system.
const exclude = git(['rev-parse', '--git-path', 'info/exclude']).trimEnd();
const local = new Set(existsSync(exclude)
  ? git(['ls-files', '--cached', '--ignored', '--exclude-from', exclude, '-z']).split('\0').filter(Boolean)
  : []);

// Match the event envelope of a session export even after it is renamed.
// Ask Git only for paths, never for the matching (potentially private) text.
const event = '"type"[[:blank:]]*:[[:blank:]]*"(session_meta|turn_context|response_item)"';
const payload = '"payload"[[:blank:]]*:[[:blank:]]*[{]';
const records = spawnSync('git', ['grep', '--cached', '-I', '-l', '-z', '-E',
  '-e', event + '[[:blank:]]*,[[:blank:]]*' + payload,
  '-e', '^[[:blank:]]*[{][[:blank:]]*"role"[[:blank:]]*:[[:blank:]]*"(assistant|developer|system)"[[:blank:]]*,[[:blank:]]*"content"[[:blank:]]*:',
  '--'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
if (records.error) throw records.error;
if (records.status !== 0 && records.status !== 1) throw Error(records.stderr || 'Could not inspect the Git index');
for (const path of records.stdout.split('\0')) if (path) local.add(path);

function issue(path, size) {
  if (!Number.isSafeInteger(size)) return '无法读取暂存对象 / unreadable Git object';
  if (size > maxBytes) return '单文件超过 10 MiB / file exceeds 10 MiB';
  if (local.has(path) || instructions.test(path) || sessionDir.test(path) || sessionFile.test(path)) {
    return '本地配置或会话记录请留在本机 / keep local settings and session records outside Git';
  }
  if (cache.test(path)) return '缓存或构建产物 / generated file';
  if (privateDir.test(path) || /\.(mcap|xvp|bag|db3|rosbag|pcap|pcapng)(\.(bz2|zst|gz|lz4|zip))?$/i.test(path) ||
      /^(apps\/web\/public\/(ros-samples|samples)|format\/(golden|conformance\/gen2)|tests\/synth\/fixtures)\//.test(path) ||
      /(^|\/)(index\.bin|\.build-complete|tracks\/[^/]+\.bin)$/i.test(path)) {
    return '录制或数据包请留在仓库外 / keep recordings outside Git';
  }
}

const modules = new Map();
for (const [i, entry] of entries.entries()) {
  if (/\.tsx?$/.test(entry.path) && !entry.path.endsWith('.d.ts')) {
    const key = entry.path.replace(/\.tsx?$/, '').toLowerCase();
    if (modules.has(key)) {
      console.error('跨平台模块重名 / ambiguous module', JSON.stringify(entry.path), JSON.stringify(modules.get(key)));
      process.exitCode = 1;
    }
    modules.set(key, entry.path);
  }
  const reason = issue(entry.path, Number(sizes[i]));
  if (!reason) continue;
  console.error(reason, JSON.stringify(entry.path));
  process.exitCode = 1;
}
