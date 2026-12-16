import { readSource, selectFiles } from '../lib/walk.mjs';

const RULE = 'GK-NO-PROD-DRYRUN';
const KEY = 'MAIL_MODE';
const ALLOWED = 'env.test.vars';

// Splits on `sep` outside quotes, brackets and braces.
function splitTop(s, sep) {
  const parts = [];
  let depth = 0, q = null, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (q === '"' && c === '\\') i++; else if (c === q) q = null; }
    else if (c === '"' || c === "'") q = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
    else if (c === sep && depth === 0) { parts.push(s.slice(start, i)); start = i + 1; }
  }
  parts.push(s.slice(start));
  return parts;
}
const keyPath = (s) => splitTop(s, '.').map((p) => p.trim().replace(/^(["'])(.*)\1$/, '$2'));

function stripComment(s) {
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (q === '"' && c === '\\') i++; else if (c === q) q = null; }
    else if (c === '"' || c === "'") q = c;
    else if (c === '#') return s.slice(0, i);
  }
  return s;
}

// Every key path assigned in a wrangler.toml with its line: [table] headers, dotted keys and inline tables are all resolved.
function* assignments(text) {
  let table = [];
  let multi = null;
  let n = 0;
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    n++;
    if (multi) { if (raw.includes(multi)) multi = null; continue; }
    const line = stripComment(raw).trim();
    if (!line) continue;
    const header = /^\[\[?(.+?)\]\]?$/.exec(line);
    if (header) { table = keyPath(header[1]); continue; }
    const eq = splitTop(line, '=');
    if (eq.length < 2) continue;
    const value = eq.slice(1).join('=').trim();
    for (const delim of ['"""', "'''"]) if (value.startsWith(delim) && !value.slice(3).includes(delim)) multi = delim;
    yield* visit([...table, ...keyPath(eq[0])], value, n);
  }
}
function* visit(path, value, line) {
  if (value.startsWith('{') && value.endsWith('}')) {
    for (const pair of splitTop(value.slice(1, -1), ',')) {
      const eq = splitTop(pair, '=');
      if (eq.length >= 2) yield* visit([...path, ...keyPath(eq[0])], eq.slice(1).join('=').trim(), line);
    }
  } else yield { path, line };
}

export async function run(root, opts = {}) {
  const findings = [];
  for (const file of selectFiles(root, opts, (f) => f === 'wrangler.toml' || f.endsWith('/wrangler.toml'))) {
    for (const { path, line } of assignments(readSource(root, file, opts))) {
      if (path.at(-1) !== KEY || !path.slice(0, -1).includes('vars') || path.slice(0, -1).join('.') === ALLOWED) continue;
      findings.push({ rule: RULE, file, line, msg: `${KEY} is set under [${path.slice(0, -1).join('.')}] but may only be set under [${ALLOWED}]` });
    }
  }
  return findings;
}
