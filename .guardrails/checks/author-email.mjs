import { spawnSync } from 'node:child_process';
import { git } from '../lib/walk.mjs';

const RULE = 'GK-AUTHOR-EMAIL';
const ALWAYS_ALLOWED = 'noreply@github.com';

export function allowedAddresses(opts) {
  const list = opts.authorEmail?.allow ?? [];
  if (!Array.isArray(list) || list.some((a) => typeof a !== 'string')) throw new Error('.guardrails/config.json: authorEmail.allow must be an array of strings');
  return new Set([ALWAYS_ALLOWED, ...list].map((a) => a.trim().toLowerCase()));
}

const emailOf = (ident) => /<([^<>]*)>[^<>]*$/.exec(ident)?.[1] ?? '';

// The identity of the commit being made (HEAD is still the previous commit at pre-commit time).
function stagedFindings(root, opts, allowed) {
  const findings = [];
  for (const kind of ['AUTHOR', 'COMMITTER']) {
    const file = `GIT_${kind}_IDENT`;
    if (opts.stats) opts.stats.scanned += 1;
    let ident;
    try {
      ident = git(root, ['var', file]);
    } catch {
      findings.push({ rule: RULE, file, line: 1, msg: `could not determine the git ${kind.toLowerCase()} identity (user.name/user.email unset)` });
      continue;
    }
    if (!allowed.has(emailOf(ident).trim().toLowerCase())) findings.push({ rule: RULE, file, line: 1, msg: `${kind.toLowerCase()} email of the commit being made is not allowed` });
  }
  return findings;
}

// Runs git (C locale so messages are stable). Returns { status, stdout, stderr }; never throws.
function gitRaw(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: (r.stderr ?? '') + (r.error ? String(r.error.message) : '') };
}
// stdout of a git command that must succeed; any failure (dubious ownership, corrupt repo, ...) is an error.
function mustGit(root, args) {
  const r = gitRaw(root, args);
  if (r.status !== 0) throw new Error(`git ${args[0]} failed in ${root}: ${r.stderr.trim().split('\n')[0]}`);
  return r.stdout;
}
// Whether a --verify --quiet lookup found the ref. Exit 1 with no message means "no such ref"; anything else is an error.
function refExists(root, ref) {
  const r = gitRaw(root, ['rev-parse', '--verify', '--quiet', ref]);
  if (r.status === 0) return true;
  if (r.status === 1 && !r.stderr.trim()) return false;
  throw new Error(`git rev-parse failed in ${root}: ${r.stderr.trim().split('\n')[0]}`);
}

function commitFindings(root, opts, allowed) {
  const note = (why) => opts.log?.(`${RULE}: ${why}`);
  const probe = gitRaw(root, ['rev-parse', '--git-dir']);
  if (probe.status !== 0) {
    if (/not a git repository/i.test(probe.stderr)) { note('not a git repository, nothing to check'); return []; }
    throw new Error(`git rev-parse failed in ${root}: ${probe.stderr.trim().split('\n')[0]}`);
  }
  if (!refExists(root, 'HEAD')) {
    const probeLog = gitRaw(root, ['log', '-n', '1', '--format=%H']);
    if (!/does not have any commits yet/i.test(probeLog.stderr)) throw new Error(`git log failed in ${root}: ${probeLog.stderr.trim().split('\n')[0] || 'HEAD is unreadable'}`);
    note('repository has no commits, nothing to check');
    return [];
  }
  const format = ['log', '--no-show-signature', '--format=%h%x1f%ae%x1f%ce%x1e'];
  let out = refExists(root, 'refs/remotes/origin/main') ? mustGit(root, [...format, 'origin/main..HEAD']) : null;
  if (!out?.trim()) {
    note(out === null ? 'no origin/main to compare against, checking HEAD only' : 'origin/main..HEAD has no commits, checking HEAD only');
    out = mustGit(root, [...format, '-n', '1', 'HEAD']);
  }
  const findings = [];
  for (const rec of out.split('\x1e')) {
    if (!rec.trim()) continue;
    const [sha, author, committer, extra] = rec.trim().split('\x1f');
    if (!/^[0-9a-f]{4,64}$/.test(sha) || author === undefined || committer === undefined || extra !== undefined) throw new Error('unparseable git log record (not echoed)');
    if (opts.stats) opts.stats.scanned += 1;
    if (!allowed.has(author.toLowerCase())) findings.push({ rule: RULE, file: `commit ${sha}`, line: 1, msg: 'author email is not allowed' });
    if (!allowed.has(committer.toLowerCase())) findings.push({ rule: RULE, file: `commit ${sha}`, line: 1, msg: 'committer email is not allowed' });
  }
  return findings;
}

export async function run(root, opts = {}) {
  const allowed = allowedAddresses(opts);
  return opts.staged ? stagedFindings(root, opts, allowed) : commitFindings(root, opts, allowed);
}
