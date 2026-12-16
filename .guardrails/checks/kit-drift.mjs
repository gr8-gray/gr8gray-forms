import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCK, hash, listVendored, parseLock } from '../lib/lock.mjs';

const RULE = 'GK-KIT-DRIFT';

// Always judges the whole working tree; --staged has no effect.
export async function run(root, opts = {}) {
  const findings = [];
  const report = (file, msg) => findings.push({ rule: RULE, file, line: 1, msg });

  let lock;
  try {
    lock = parseLock(readFileSync(join(root, LOCK), 'utf8'));
  } catch (e) {
    report(LOCK, e.code === 'ENOENT' ? 'the lock file is missing' : `the lock file is malformed or unreadable (${e.message})`);
    return findings;
  }

  const present = new Map(listVendored(root, opts).map((f) => [f.path, f]));
  if (opts.stats) opts.stats.scanned += present.size;
  for (const [path, expected] of Object.entries(lock.files)) {
    const f = present.get(path);
    if (!f) report(path, 'vendored file is missing');
    else if (!f.regular) report(path, 'vendored file is not a regular file');
    else if (hash(readFileSync(join(root, path))) !== expected) report(path, 'vendored file was changed locally');
  }
  for (const path of present.keys()) if (!Object.hasOwn(lock.files, path)) report(path, 'file is not listed in the lock');

  for (const [path, synced] of Object.entries(lock.presets)) {
    const note = (what) => opts.log?.(`${RULE}: ${path} ${what} (allowed)`);
    if (synced === null) note('was not installed by the kit');
    else if (!existsSync(join(root, path))) note('is missing');
    else if (hash(readFileSync(join(root, path))) !== synced) note("differs from the kit's version");
  }
  return findings;
}
