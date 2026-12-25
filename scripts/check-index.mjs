// Inspect the index, including forced additions and partially staged files.
// CI runs the same check after checkout, without needing the parent commit.
import { execFileSync } from 'node:child_process';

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
function issue(path, size) {
  if (!Number.isSafeInteger(size)) return '无法读取暂存对象 / unreadable Git object';
  if (size > maxBytes) return '单文件超过 10 MiB / file exceeds 10 MiB';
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
