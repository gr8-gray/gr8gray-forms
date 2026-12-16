import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { emailRegex } from '../lib/email.mjs';

const RULE = 'GK-TYPECHECK';
const CONFIG_FILE = '.guardrails/config.json';
const DEFAULT_BASELINE = '.guardrails/typecheck-baseline.json';
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// typecheck config with defaults applied: { cmd: string|null, baselineFile, timeoutSec }.
function settings(opts) {
  const c = opts.typecheck ?? {};
  if (c.cmd !== undefined && (typeof c.cmd !== 'string' || !c.cmd.trim())) throw new Error(`${CONFIG_FILE}: typecheck.cmd must be a non-empty string`);
  const baselineFile = c.baselineFile ?? DEFAULT_BASELINE;
  if (typeof baselineFile !== 'string' || !baselineFile) throw new Error(`${CONFIG_FILE}: typecheck.baselineFile must be a non-empty string`);
  const timeoutSec = c.timeoutSec ?? 600;
  if (typeof timeoutSec !== 'number' || !(timeoutSec > 0)) throw new Error(`${CONFIG_FILE}: typecheck.timeoutSec must be a positive number`);
  return { cmd: c.cmd?.trim() || null, baselineFile, timeoutSec };
}

function baselinePath(root, cfg) {
  const abs = resolve(root, cfg.baselineFile);
  const rel = relative(root, abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`${CONFIG_FILE}: typecheck.baselineFile must be a file inside the repo`);
  return abs;
}

// Allowed error count, or null when there is no baseline file yet.
function readBaseline(root, cfg) {
  const p = baselinePath(root, cfg);
  if (!existsSync(p)) return null;
  let n;
  try { n = JSON.parse(readFileSync(p, 'utf8')).errors; } catch (e) { throw new Error(`invalid ${cfg.baselineFile}: ${e.message}`); }
  if (!Number.isInteger(n) || n < 0) throw new Error(`invalid ${cfg.baselineFile}: "errors" must be a non-negative integer`);
  return n;
}

// tsc errors with a file position (`a.ts(1,2): error TS2322`, `a.ts:1:2 - error TS2322`).
const TSC_ERROR = /\berror\s+TS\d+/;
const POSITION = /\(\d+,\d+\)|:\d+:\d+/;

// Error counts in command output: astro check's `- N errors` summary plus tsc `error TSnnnn` lines (astro's own
// `error ts(NNNN)` lines are not counted again). `unpositioned` = tsc errors without a file position (tsconfig/usage errors).
export function countErrors(output) {
  const lines = output.split(/\r?\n/);
  const summary = [...output.matchAll(/^\s*-\s+(\d+)\s+errors?\s*$/gim)];
  const tscLines = lines.filter((l) => TSC_ERROR.test(l));
  const unpositioned = tscLines.filter((l) => !POSITION.test(l)).length;
  let count = (summary.length ? Number(summary.at(-1)[1]) : lines.filter((l) => /\berror\s+ts\(\d+\)/i.test(l)).length) + tscLines.length;
  if (!count) count = Number(/\bFound\s+(\d+)\s+errors?\b/i.exec(output)?.[1] ?? 0);
  return { count, unpositioned };
}

// Output tail for messages: addresses redacted, home directory shortened.
const safe = (s) => {
  const home = homedir();
  s = s.replace(emailRegex(), '<email>');
  return home && home !== '/' ? s.split(home).join('~') : s;
};
const tail = (output) => safe(output).split(/\r?\n/).map((l) => l.trim().slice(0, 160)).filter(Boolean).slice(-5).join(' | ');

// Runs typecheck.cmd in root. { ok: true, count } or { ok: false, problem } when the command did not produce a trustworthy count.
export function measure(root, cfg) {
  const r = spawnSync(cfg.cmd, { shell: true, cwd: root, encoding: 'utf8', timeout: cfg.timeoutSec * 1000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } });
  const output = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.replace(ANSI, '');
  if (r.error?.code === 'ETIMEDOUT') return { ok: false, problem: `typecheck.cmd timed out and was killed after ${cfg.timeoutSec}s. Last output: ${tail(output)}` };
  if (r.error) return { ok: false, problem: `typecheck.cmd could not run (${r.error.code ?? r.error.message}). Last output: ${tail(output)}` };
  if (r.signal) return { ok: false, problem: `typecheck.cmd was killed by ${r.signal}. Last output: ${tail(output)}` };
  const { count, unpositioned } = countErrors(output);
  if (unpositioned) return { ok: false, problem: `typecheck.cmd reported ${plural(unpositioned, 'tsc error')} without a file position (a tsconfig or usage problem), so the run did not check the code. Last output: ${tail(output)}` };
  if (r.status !== 0 && count === 0) return { ok: false, problem: `typecheck.cmd exited ${r.status} without reporting any type errors, so it did not really run. Last output: ${tail(output)}` };
  return { ok: true, count };
}

export async function run(root, opts = {}) {
  const cfg = settings(opts);
  if (!cfg.cmd) { opts.log?.(`${RULE}: not configured (set typecheck.cmd in ${CONFIG_FILE}), nothing checked`); return []; }
  baselinePath(root, cfg);
  if (opts.stats) opts.stats.scanned += 1;
  const m = measure(root, cfg);
  if (!m.ok) return [{ rule: RULE, file: CONFIG_FILE, line: 1, msg: m.problem }];
  const baseline = readBaseline(root, cfg);
  const allowed = baseline ?? 0;
  if (m.count > allowed) {
    return [{ rule: RULE, file: cfg.baselineFile, line: 1, msg: `typecheck reports ${plural(m.count, 'type error')}, but the baseline allows ${allowed}${baseline === null ? ' (no baseline file)' : ''}` }];
  }
  if (m.count < allowed) opts.log?.(`${RULE}: baseline can drop to ${m.count}, run \`kit ratchet\``);
  return [];
}

// kit ratchet: records the current error count as the baseline. status: 'written' | 'unchanged' | 'refused' | 'failed' | 'unconfigured'.
export function ratchet(root, opts = {}, { allowIncrease = false } = {}) {
  const cfg = settings(opts);
  if (!cfg.cmd) return { status: 'unconfigured', message: `typecheck.cmd is not set in ${CONFIG_FILE}` };
  const m = measure(root, cfg);
  if (!m.ok) return { status: 'failed', message: `not writing the baseline: ${m.problem}` };
  const previous = readBaseline(root, cfg);
  if (previous === m.count) return { status: 'unchanged', count: m.count, message: `baseline already ${m.count} (${cfg.baselineFile})` };
  if (previous !== null && m.count > previous && !allowIncrease) {
    return { status: 'refused', count: m.count, previous, message: `refusing to raise the baseline from ${previous} to ${m.count}; fix the new errors, or pass --allow-increase if you accept them` };
  }
  const p = baselinePath(root, cfg);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify({ errors: m.count }, null, 2)}\n`);
  return { status: 'written', count: m.count, previous, message: `baseline set to ${m.count}${previous === null ? ' (new)' : ` (was ${previous})`} in ${cfg.baselineFile}` };
}
