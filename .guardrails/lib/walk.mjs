import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative } from 'node:path';

const SKIP = new Set(['.git', 'node_modules', 'dist', '.guardrails', 'test-results', 'playwright-report']);

// All regular files under root as root-relative paths (forward slashes), skipping the SKIP directories (git data, installs, build and test output, the kit).
export function walk(root, dir = root) {
  const out = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(d.name)) continue;
    const p = join(dir, d.name);
    if (d.isDirectory()) out.push(...walk(root, p));
    else if (d.isFile()) out.push(relative(root, p).split('\\').join('/'));
  }
  return out.sort();
}

// Runs git without a shell (argument array, cwd = root); returns stdout as a string, throws "git <cmd> failed in <root>: ..." otherwise.
export function git(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    throw new Error(`git ${args[0]} failed in ${root}: ${String(e.stderr || e.message).trim()}`);
  }
}

// Staged paths (added/copied/modified/renamed) under root, NUL-delimited so odd names are safe. Submodule
// (gitlink, mode 160000) entries are skipped: they are directories in the working tree and have no blob in the index.
function stagedFiles(root) {
  const tokens = git(root, ['diff', '--cached', '--raw', '--diff-filter=ACMR', '--relative', '-z', '--no-abbrev']).split('\0');
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const meta = tokens[i];
    if (!meta.startsWith(':')) continue;
    const [, newMode, , , status] = meta.split(' ');
    const path = /^[RC]/.test(status) ? tokens[(i += 2)] : tokens[++i];
    if (path && newMode !== '160000' && !path.split('/').some((s) => SKIP.has(s))) out.push(path);
  }
  return out.sort();
}

// Files under root matching predicate(relPath); in staged mode only staged files.
// Adds the count to opts.stats.scanned when present.
export function selectFiles(root, opts, predicate) {
  const files = (opts?.staged ? stagedFiles(root) : walk(root)).filter(predicate);
  if (opts?.stats) opts.stats.scanned += files.length;
  return files;
}

// Text of a file as the check should judge it: the index copy when opts.staged, else the working file.
export function readSource(root, rel, opts) {
  if (opts?.staged) return git(root, ['show', `:./${rel}`]);
  return readFileSync(join(root, rel), 'utf8');
}

// Compiles a path pattern from config (exact path, "dir/" prefix, or glob with * and **) to a test function.
export function pathMatcher(pattern) {
  if (pattern.endsWith('/')) return (p) => p.startsWith(pattern);
  const re = pattern.split(/(\*\*\/|\*\*|\*)/).map((s) => (s === '**/' ? '(?:.*/)?' : s === '**' ? '.*' : s === '*' ? '[^/]*' : s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))).join('');
  const rx = new RegExp(`^${re}$`);
  return (p) => rx.test(p);
}

// Whether root-relative `rel` (file or directory) exists: in the index when opts.staged, else in the working tree.
export function pathExists(root, rel, opts) {
  if (!opts?.staged) return existsSync(join(root, rel));
  const norm = posix.normalize(rel).replace(/\/$/, '');
  if (norm === '..' || norm.startsWith('../')) return false;
  try {
    return git(root, ['--literal-pathspecs', 'ls-files', '--cached', '-z', '--', `./${norm}`]).length > 0;
  } catch {
    return false;
  }
}
