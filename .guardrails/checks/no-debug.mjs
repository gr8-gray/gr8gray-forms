import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { blankHtmlComments, lineOf, splitJs } from '../lib/jsmask.mjs';
import { pathMatcher, readSource, selectFiles } from '../lib/walk.mjs';

const RULE = 'GK-NO-DEBUG';
const SOURCE = /^src\/.*\.(ts|js|mjs|astro|jsx|tsx)$/;
const CONSOLE = /(?<![\w$])console\s*\??\.\s*(log|warn|debug)\b/g;
const DEBUGGER = /(?<![\w$.])debugger\b/g;
const BAD_SUBJECT = /^\s*(debug|wip)(\([^)]*\))?!?:/i;

// debugger counts only as a statement: the previous token ends one (or a newline follows a token that cannot
// continue an expression, for semicolon-free code) and the next token does not continue an expression.
function debuggerStatements(code) {
  const hits = [];
  for (const m of code.matchAll(DEBUGGER)) {
    const before = code.slice(0, m.index).trimEnd();
    const newline = code.slice(before.length, m.index).includes('\n');
    const after = code.slice(m.index + m[0].length).trimStart()[0];
    const startsStatement = before === '' || /[;{}):]$/.test(before) || /\belse$/.test(before)
      || (newline && !/[,+\-*/%=&|^?.([<>!~]$/.test(before));
    if (startsStatement && !(after && ':=.(,'.includes(after))) hits.push(m.index);
  }
  return hits;
}

function sourceFindings(root, opts) {
  const allow = (opts.noDebug?.allow ?? []).map(pathMatcher);
  const findings = [];
  for (const file of selectFiles(root, opts, (f) => SOURCE.test(f) && !allow.some((ok) => ok(f)))) {
    const text = readSource(root, file, opts);
    const { code } = splitJs(file.endsWith('.astro') ? blankHtmlComments(text) : text);
    const hits = [...[...code.matchAll(CONSOLE)].map((m) => [m.index, `console.${m[1]} left in source`]),
      ...debuggerStatements(code).map((i) => [i, 'debugger statement left in source'])];
    for (const [index, msg] of hits.sort((a, b) => a[0] - b[0])) findings.push({ rule: RULE, file, line: lineOf(code, index), msg });
  }
  return findings;
}

function messageFindings(opts) {
  if (opts.stats) opts.stats.scanned += 1;
  const lines = readFileSync(opts.commitMsg, 'utf8').split('\n');
  const i = lines.findIndex((l) => l.trim() && !l.startsWith('#'));
  if (i < 0 || !BAD_SUBJECT.test(lines[i])) return [];
  return [{ rule: RULE, file: opts.commitMsg, line: i + 1, msg: `commit subject starts with "${lines[i].trim().split(':')[0]}:"` }];
}

// debug:/wip: commits not yet on origin/main, so skipping hooks does not skip the rule.
function commitFindings(root, opts) {
  const note = (why) => opts.log?.(`${RULE}: skipped commit subject scan (${why})`);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try { git('rev-parse', '--git-dir'); } catch { note('not a git repository'); return []; }
  try { git('rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'); } catch { note('no origin/main to compare against'); return []; }
  const out = git('log', 'origin/main..HEAD', '--format=%h%x00%s%x00');
  const findings = [];
  const parts = out.split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const sha = parts[i].trim();
    if (BAD_SUBJECT.test(parts[i + 1])) findings.push({ rule: RULE, file: `commit ${sha}`, line: 1, msg: `commit subject starts with "${parts[i + 1].trim().split(':')[0]}:"` });
  }
  return findings;
}

export async function run(root, opts = {}) {
  if (opts.commitMsg) return messageFindings(opts);
  const findings = sourceFindings(root, opts);
  if (!opts.staged) findings.push(...commitFindings(root, opts));
  return findings;
}
