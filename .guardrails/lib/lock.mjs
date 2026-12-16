// The lock file and the vendored tree it describes; shared by kit sync and GK-KIT-DRIFT.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';

export const DIR = '.guardrails';
export const LOCK = `${DIR}/rules.lock.json`;
const TARGET_OWNED = new Set([`${DIR}/config.json`, `${DIR}/typecheck-baseline.json`]);

// CRLF counts as LF, so a checkout with line-ending conversion (core.autocrlf) hashes the same.
export const hash = (content) => createHash('sha256').update(Buffer.from(content).toString('latin1').replace(/\r\n/g, '\n'), 'latin1').digest('hex');

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isHash = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const isVendoredPath = (p) => p.startsWith(`${DIR}/`) && posix.normalize(p) === p && !p.includes('\\') && p !== LOCK && !TARGET_OWNED.has(p);

// Parsed lock; throws when it is not one that kit sync could have written.
export function parseLock(text) {
  const lock = JSON.parse(text);
  if (!isObject(lock)) throw new Error('not a JSON object');
  if (!Array.isArray(lock.rules) || !lock.rules.length || lock.rules.some((r) => typeof r !== 'string')) throw new Error('"rules" must be a list of rule IDs');
  if (!isObject(lock.files) || !Object.keys(lock.files).length) throw new Error('"files" must list the vendored files');
  for (const [p, h] of Object.entries(lock.files)) if (!isVendoredPath(p) || !isHash(h)) throw new Error(`bad "files" entry ${p}`);
  if (!isObject(lock.presets)) throw new Error('"presets" must be an object');
  for (const [p, h] of Object.entries(lock.presets)) if (posix.normalize(p) !== p || /^(\/|\.\.)/.test(p) || !(h === null || isHash(h))) throw new Error(`bad "presets" entry ${p}`);
  return lock;
}

// Everything under .guardrails/ except the lock and the files the target owns: [{ path, regular }].
// The shared walk skips .guardrails. Symlinks are listed, never followed.
export function listVendored(root, config = {}) {
  const baseline = config.typecheck?.baselineFile;
  const owned = (p) => p === LOCK || TARGET_OWNED.has(p) || (typeof baseline === 'string' && posix.normalize(baseline) === p);
  const out = [];
  const visit = (dir) => {
    for (const d of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${d.name}`;
      if (d.isDirectory()) visit(path);
      else if (!owned(path)) out.push({ path, regular: d.isFile() });
    }
  };
  const top = lstatSync(join(root, DIR), { throwIfNoEntry: false });
  if (top?.isDirectory()) visit(DIR);
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}
