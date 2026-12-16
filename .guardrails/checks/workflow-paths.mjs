import { posix } from 'node:path';
import { WORKFLOW_FILE, get, isMap, isScalar, isSeq, parseYaml } from '../lib/yamlish.mjs';
import { pathExists, readSource, selectFiles } from '../lib/walk.mjs';

const RULE = 'GK-WORKFLOW-PATHS';
// Directory names a build, install or test step produces; a path with one of them at any segment may be absent from the repo.
const BUILD_OUTPUT = new Set(['dist', 'build', 'out', 'coverage', 'node_modules', '.astro', '.next', '.output', '.wrangler', '.cache', 'target', '.turbo', '.svelte-kit', '.nuxt', 'playwright-report', 'blob-report', 'test-results']);
const CREATES_PATH = /^actions\/(checkout|download-artifact|cache)([/@]|$)/; // `path:` is a destination, not a source
const UPLOADS_PATH = /^actions\/(upload-artifact|upload-pages-artifact)([/@]|$)/; // `path:` is usually a build output
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Values that cannot be judged statically: expressions, shell variables/substitutions, globs, absolute and home paths.
const unknowable = (p) => !p || /[$`*?[\]{}\\]|^[!~/]/.test(p) || p === '-';

// The value without quotes, or null when it cannot be judged statically.
function plain(p) {
  p = p.trim().replace(/^(["'])(.*)\1$/, '$2').trim();
  return unknowable(p) ? null : p;
}

// "./a//b/" -> "a/b"; "" for the repo root; null when it leaves the repo or is unknowable.
function clean(p) {
  p = plain(p);
  if (p === null) return null;
  const n = posix.normalize(p).replace(/\/+$/, '');
  if (n === '..' || n.startsWith('../')) return null;
  return n === '.' ? '' : n;
}

// True when normalized path `p` lies strictly below directory `dir` ('' = workspace root).
const below = (p, dir) => p !== dir && (dir === '' || p.startsWith(`${dir}/`));

// What each kind of command really creates, given its target:
//   parents    it also creates the target's missing parent directories
//   contents   paths below the target may exist afterwards (mkdir: later commands may fill the new directory)
//   noLockfile its contents never excuse a missing lockfile: those are committed, not produced by later commands
//   intoCwd    the target may be the directory the command runs in, which then gains unknown contents
const FILE = {}; // > / >> / tee
const MKDIR = { contents: true, noLockfile: true };
const MKDIR_P = { ...MKDIR, parents: true };
const CLONE = { contents: true, parents: true, intoCwd: true };
const ACTION_PATH = { contents: true, parents: true }; // `path:` of checkout, download-artifact, cache

// Records the paths a workflow creates itself, so that their absence from the repo is not a finding.
function creations() {
  const exact = new Set(); // created paths
  // Directories with unknown contents: everything below them is exempt, they themselves are not.
  const filled = new Set();
  const filledNoLockfile = new Set();
  const inside = (n, dirs) => [...dirs].some((dir) => below(n, dir));
  return {
    // cwd = directory the command runs in. It must already exist, so it and the directories above it are never created here.
    add(target, kind, cwd) {
      const preexisting = (p) => p === cwd || below(cwd, p);
      const makesTarget = !preexisting(target);
      if (makesTarget) exact.add(target);
      if (kind.contents && (makesTarget || (kind.intoCwd && target === cwd))) (kind.noLockfile ? filledNoLockfile : filled).add(target);
      if (!kind.parents) return;
      for (let p = posix.dirname(target); p !== '.'; p = posix.dirname(p)) if (!preexisting(p)) exact.add(p);
    },
    has: (n, lockfile) => exact.has(n) || inside(n, filled) || (!lockfile && inside(n, filledNoLockfile)),
  };
}

// Lines of a scalar node: block scalars give one entry per line, plain scalars one.
const linesOf = (node) => (node.lines ?? [{ text: node.value, line: node.line }]);

// Options of `git clone` that consume the next argument.
const CLONE_VALUE_FLAGS = new Set(['-b', '--branch', '-o', '--origin', '-c', '--config', '--depth', '--reference', '--reference-if-able', '--separate-git-dir', '--template', '-j', '--jobs', '--filter', '--shallow-since', '--shallow-exclude', '-u', '--upload-pack', '--server-option', '--bundle-uri', '--ref-format']);

// Splits one script line into simple commands; `(` opens and trailing `)` closes a subshell.
const SEGMENT_SPLIT = /&&|\|\||;|\|/;

// Walks a run script tracking the working directory (null = unknown), as the shell would:
//   onCd(target, arg, line)        a cd that resolved inside the repo; return false to stop following (cwd becomes unknown)
//   onCreate(path, kind, cwd)      a path the script creates, the kind of command (FILE, MKDIR, ...) and the directory it ran in
function walkRun(node, base, { onCd, onCreate }) {
  let cwd = base;
  const stack = [];
  const resolveIn = (arg) => {
    const p = plain(arg);
    if (p === null || cwd === null) return null;
    const t = posix.normalize(posix.join(cwd, p)).replace(/^\.$/, '').replace(/\/+$/, '');
    return t === '..' || t.startsWith('../') ? null : t;
  };
  const create = (arg, kind) => { const d = resolveIn(arg); if (d !== null) onCreate(d, kind, cwd); };
  for (const { text, line } of linesOf(node)) {
    const t = text.replace(/(^|\s)#.*$/, '').trim();
    if (!t) continue;
    const guarded = /\bif\b|\[\s+-\w\s|\btest\s+-\w/.test(t);
    for (const seg of t.split(SEGMENT_SPLIT)) {
      let s = seg.trim();
      while (s.startsWith('(')) { stack.push(cwd); s = s.slice(1).trim(); }
      s = s.replace(/^(then|do|else)\s+/, '');
      for (const m of s.matchAll(/\d?>>?\s*([^\s;&|)<>]+)/g)) if (!m[1].startsWith('&')) create(m[1], FILE);
      const words = s.replace(/\)+$/, '').split(/\s+/);
      if (words[0] === 'tee') for (const w of words.slice(1)) if (!w.startsWith('-')) create(w, FILE);
      if (words[0] === 'mkdir') {
        const kind = words.some((w) => w === '--parents' || /^-[A-Za-z]*p/.test(w)) ? MKDIR_P : MKDIR;
        for (const w of words.slice(1)) if (!w.startsWith('-')) create(w, kind);
      }
      if (words[0] === 'git' && words[1] === 'clone') {
        const pos = [];
        for (let i = 2; i < words.length; i++) {
          if (words[i].startsWith('-')) { if (CLONE_VALUE_FLAGS.has(words[i])) i++; } else pos.push(words[i]);
        }
        const dir = pos[1] ?? pos[0]?.replace(/[/\\]+$/, '').replace(/\.git$/, '').split(/[/:\\]/).pop();
        if (dir) create(dir, CLONE);
      }
      const m = /^cd(?:\s+(?:--\s+)?(.*))?$/.exec(s);
      if (m && (guarded || !m[1])) cwd = null;
      else if (m) {
        const arg = /^(["'])(.*?)\1/.exec(m[1])?.[2] ?? m[1].split(/\s+/)[0].replace(/\)+$/, '');
        const target = resolveIn(arg);
        cwd = target !== null && onCd(target, arg, line) !== false ? target : null;
      }
      for (let i = (s.match(/\)+$/)?.[0].length ?? 0); i > 0 && stack.length; i--) cwd = stack.pop();
    }
  }
}

export async function run(root, opts = {}) {
  const findings = [];
  for (const file of selectFiles(root, opts, (f) => WORKFLOW_FILE.test(f))) {
    const doc = parseYaml(readSource(root, file, opts));
    if (!isMap(doc)) continue;
    const jobs = isMap(get(doc, 'jobs')) ? get(doc, 'jobs').entries.map((e) => e.value).filter(isMap) : [];
    const stepsOf = (j) => (isSeq(get(j, 'steps')) ? get(j, 'steps').items.filter(isMap) : []);
    const defaultOf = (n) => get(get(get(n, 'defaults'), 'run'), 'working-directory');
    const stepBase = (job, step, strict) => {
      const node = get(step, 'working-directory') ?? defaultOf(job) ?? defaultOf(doc);
      if (!isScalar(node) || node.lines) return node ? null : '';
      const n = clean(node.value);
      return n !== null && (!strict || isRuntime(n) || pathExists(root, n, opts)) ? n : null;
    };

    const created = creations();
    for (const job of jobs) {
      for (const step of stepsOf(job)) {
        const uses = isScalar(get(step, 'uses')) ? get(step, 'uses').value : '';
        const path = get(get(step, 'with'), 'path');
        if (CREATES_PATH.test(uses) && isScalar(path)) { const n = clean(path.value); if (n) created.add(n, ACTION_PATH, ''); }
      }
    }
    const isRuntime = (n, lockfile = false) => n.split('/').some((seg) => BUILD_OUTPUT.has(seg)) || created.has(n, lockfile);
    for (const job of jobs) {
      for (const step of stepsOf(job)) {
        if (isScalar(get(step, 'run'))) walkRun(get(step, 'run'), stepBase(job, step, false), { onCd: () => true, onCreate: created.add });
      }
    }

    const steps = jobs.flatMap(stepsOf);
    const mentions = steps.flatMap((s) => [get(s, 'run'), ...(isMap(get(s, 'with')) ? get(s, 'with').entries.map((e) => e.value) : [])].filter(isScalar));
    const mentioned = (seg, node) => mentions.some((m) => m !== node && new RegExp(`(?<![\\w./-])${esc(seg)}(?![\\w-])`).test(m.value));

    const report = (line, msg) => findings.push({ rule: RULE, file, line, msg });
    // Checks one path (or each line of a block scalar); true when every value is known to exist or is not judgeable.
    const checkPaths = (node, label, { output = false } = {}) => {
      let ok = true;
      for (const { text, line } of linesOf(node)) {
        const raw = text.trim().replace(/^-\s+/, '');
        if (!raw || raw.startsWith('#')) continue;
        const n = clean(raw);
        if (n === null) { ok = false; continue; }
        if (n === '' || isRuntime(n, label === 'cache-dependency-path') || (output && mentioned(n.split('/')[0], node))) continue;
        if (!pathExists(root, n, opts)) { report(line, `${label} ${raw} does not exist in the repo`); ok = false; }
      }
      return ok;
    };

    const docDefault = defaultOf(doc);
    if (isScalar(docDefault)) checkPaths(docDefault, 'working-directory');
    for (const job of jobs) {
      if (isScalar(defaultOf(job))) checkPaths(defaultOf(job), 'working-directory');
      for (const step of stepsOf(job)) {
        const wd = get(step, 'working-directory');
        const wdOk = isScalar(wd) ? checkPaths(wd, 'working-directory') : true;
        const uses = isScalar(get(step, 'uses')) ? get(step, 'uses').value : '';
        const withMap = get(step, 'with');
        if (isMap(withMap)) {
          for (const e of withMap.entries) {
            if (!isScalar(e.value)) continue;
            if (e.key === 'cache-dependency-path' || e.key === 'working-directory') checkPaths(e.value, e.key);
            else if (e.key === 'path' && !CREATES_PATH.test(uses)) checkPaths(e.value, 'path', { output: UPLOADS_PATH.test(uses) });
          }
        }
        if (isScalar(get(step, 'run'))) {
          const base = wdOk ? stepBase(job, step, true) : null;
          walkRun(get(step, 'run'), base, {
            onCreate: () => {},
            onCd: (target, arg, line) => {
              if (target === '' || isRuntime(target) || pathExists(root, target, opts)) return true;
              report(line, `cd ${arg}: ${target} does not exist in the repo`);
              return false;
            },
          });
        }
      }
    }
  }
  return findings;
}
