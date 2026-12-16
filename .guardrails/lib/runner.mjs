import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (path) => import(pathToFileURL(path).href);

export function loadConfig(root) {
  const p = join(root, '.guardrails', 'config.json');
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch (e) {
    throw new Error(`invalid ${p}: ${e.message}`);
  }
}

// Resolve --rules ids against the catalog; unknown or check-less ids are errors.
export function selectEntries(catalog, ids) {
  if (!ids) {
    const all = catalog.filter((e) => e.check);
    if (!all.length) throw new Error('no check-backed rules in the catalog');
    return all;
  }
  if (!ids.length) throw new Error('no rules selected');
  return [...new Set(ids)].map((id) => {
    const e = catalog.find((x) => x.id === id);
    if (!e) throw new Error(`unknown rule ID: ${id}`);
    if (!e.check) throw new Error(`rule ${id} has no check module (enforced_by: ${e.enforced_by})`);
    return e;
  });
}

export async function runEntry(kitRoot, entry, root, opts = {}) {
  try {
    const mod = await load(join(kitRoot, entry.check));
    return await mod.run(root, opts);
  } catch (e) {
    throw new Error(`${entry.id}: check failed: ${e.message}`);
  }
}

// Runs entries against root with a fresh opts.stats per rule (opts.log lets a check print notes); logs "<ID>: N files scanned" per rule.
// Returns { findings, scanned: { [ruleId]: n } }.
export async function runChecks({ kitRoot, root, entries, opts = {}, log = console.log }) {
  if (!entries.length) throw new Error('no rules to run');
  const findings = [];
  const scanned = {};
  for (const e of entries) {
    const stats = { scanned: 0 };
    findings.push(...(await runEntry(kitRoot, e, root, { ...opts, stats, log })));
    scanned[e.id] = stats.scanned;
    log(`${e.id}: ${stats.scanned} files scanned`);
  }
  return { findings, scanned };
}

async function runOnCopy(kitRoot, entry, side) {
  const fixDir = join(kitRoot, entry.fixture);
  const src = join(fixDir, side);
  if (!existsSync(src)) throw new Error(`${entry.id}: missing fixture dir ${entry.fixture}${side}/`);
  const tmp = mkdtempSync(join(tmpdir(), `gk-${entry.id}-${side}-`));
  try {
    cpSync(src, tmp, { recursive: true });
    const setup = join(fixDir, 'setup.mjs');
    if (existsSync(setup)) await (await load(setup)).setup(tmp, side);
    return await runEntry(kitRoot, entry, tmp, { ...loadConfig(tmp), stats: { scanned: 0 } });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// badFlagged: bad fixture yields a finding with the entry's own rule ID.
// goodClean: good fixture yields no findings at all.
export async function runFixtures(entry, kitRoot) {
  const bad = await runOnCopy(kitRoot, entry, 'bad');
  const good = await runOnCopy(kitRoot, entry, 'good');
  return { badFlagged: bad.some((f) => f.rule === entry.id), goodClean: good.length === 0 };
}

// Runs every entry; returns { failed } (external entries are listed, never counted as passed).
export async function runAllFixtures(catalog, kitRoot, log = console.log) {
  let failed = 0, passed = 0, external = 0;
  for (const e of catalog) {
    if (e.enforced_by) {
      external++;
      log(`EXTERNAL ${e.id} — enforced by ${e.enforced_by}`);
      continue;
    }
    let r;
    try {
      r = await runFixtures(e, kitRoot);
    } catch (err) {
      failed++;
      log(`FAIL ${e.id} — ${err.message}`);
      continue;
    }
    if (r.badFlagged && r.goodClean) { passed++; log(`PASS ${e.id}`); continue; }
    failed++;
    log(`FAIL ${e.id} — ${!r.badFlagged ? 'bad fixture not flagged' : ''}${!r.badFlagged && !r.goodClean ? '; ' : ''}${!r.goodClean ? 'good fixture flagged' : ''}`);
  }
  log(`${passed} passed, ${failed} failed, ${external} external`);
  return { failed, passed, external };
}
