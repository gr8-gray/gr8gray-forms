#!/usr/bin/env node
import { existsSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from '../lib/catalog.mjs';
import { format, exitWith } from '../lib/report.mjs';
import { loadConfig, runAllFixtures, runChecks, selectEntries } from '../lib/runner.mjs';

const kitRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const vendored = basename(kitRoot) === '.guardrails';

function die(msg) {
  console.error(`kit: ${msg}`);
  process.exit(2);
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (vendored && (cmd === 'test' || cmd === 'sync')) die(`"${cmd}" only works in the guardrails-kit repo; this is a vendored copy`);
  const catalog = loadCatalog(join(kitRoot, 'rules', 'catalog.yaml'));

  if (cmd === 'test') {
    const { failed } = await runAllFixtures(catalog, kitRoot);
    process.exit(failed ? 1 : 0);
  }

  if (cmd === 'check') {
    const flags = { rules: undefined, staged: false, commitMsg: undefined };
    const pos = [];
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--staged') flags.staged = true;
      else if (rest[i] === '--commit-msg') {
        if (!rest[i + 1] || rest[i + 1].startsWith('--')) die('--commit-msg needs a file path');
        flags.commitMsg = resolve(rest[++i]);
      } else if (rest[i] === '--rules') {
        if (!rest[i + 1]) die('--rules needs a comma-separated list');
        flags.rules = rest[++i].split(',').filter(Boolean);
      } else if (rest[i].startsWith('--')) die(`unknown flag ${rest[i]}`);
      else pos.push(rest[i]);
    }
    if (pos.length !== 1) die('usage: kit check <root> [--rules A,B] [--staged] [--commit-msg <file>]');
    const root = resolve(pos[0]);
    if (!existsSync(root) || !statSync(root).isDirectory()) die(`not a directory: ${root}`);
    const opts = { ...loadConfig(root) };
    if (flags.rules) opts.rules = flags.rules;
    if (flags.staged) opts.staged = true;
    if (flags.commitMsg) opts.commitMsg = flags.commitMsg;
    const entries = selectEntries(catalog, flags.rules);
    const { findings } = await runChecks({ kitRoot, root, entries, opts });
    for (const f of findings) console.log(format(f, catalog.find((e) => e.id === f.rule)));
    exitWith(findings);
  }

  if (cmd === 'ratchet') {
    let allowIncrease = false;
    const pos = [];
    for (const a of rest) {
      if (a === '--allow-increase') allowIncrease = true;
      else if (a.startsWith('--')) die(`unknown flag ${a}`);
      else pos.push(a);
    }
    if (pos.length !== 1) die('usage: kit ratchet <root> [--allow-increase]');
    const root = resolve(pos[0]);
    if (!existsSync(root) || !statSync(root).isDirectory()) die(`not a directory: ${root}`);
    // Imported here because a vendored copy has this module only when its rule is active.
    if (!catalog.some((e) => e.id === 'GK-TYPECHECK')) die('GK-TYPECHECK is not active in this copy, so there is no baseline to ratchet');
    const { ratchet } = await import('../checks/typecheck-ratchet.mjs');
    const r = ratchet(root, loadConfig(root), { allowIncrease });
    if (r.status === 'unconfigured') die(r.message);
    if (r.status === 'refused' || r.status === 'failed') {
      console.error(`kit: ${r.message}`);
      process.exit(1);
    }
    console.log(r.message);
    process.exit(0);
  }

  if (cmd === 'sync') {
    const usage = 'usage: kit sync <target> --stack <tag,tag> [--force] [--allow-dirty]';
    const flags = { stack: [], force: false, allowDirty: false };
    const pos = [];
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--stack') flags.stack = (rest[++i] ?? '').split(',').map((t) => t.trim()).filter(Boolean);
      else if (rest[i] === '--force') flags.force = true;
      else if (rest[i] === '--allow-dirty') flags.allowDirty = true;
      else if (rest[i].startsWith('--')) die(`unknown flag ${rest[i]}`);
      else pos.push(rest[i]);
    }
    if (pos.length !== 1 || !flags.stack.length) die(usage);
    const target = resolve(pos[0]);
    if (!existsSync(target) || !statSync(target).isDirectory()) die(`not a directory: ${target}`);
    const { sync } = await import('../lib/sync.mjs');
    sync({ kitRoot, target, ...flags });
    return;
  }

  die(`unknown command ${cmd ?? '(none)'}. Commands: test, check <root> [--rules A,B] [--staged] [--commit-msg <file>], ratchet <root> [--allow-increase], sync <target> --stack <tag,tag> [--force] [--allow-dirty]`);
}

main(process.argv.slice(2)).catch((e) => die(e.message));
