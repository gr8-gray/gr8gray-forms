import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { git, readSource, selectFiles } from '../lib/walk.mjs';
import { emailRegex } from '../lib/email.mjs';
import { allowedAddresses } from './author-email.mjs';

const RULE = 'GK-PUBLIC-TEXT';
const DEFAULT_DENYLIST = '~/.config/guardrails/denylist.txt';
const EXEMPT_DOMAINS = ['example.com', 'example.org'];
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|bmp|tiff?|psd|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|br|bz2|7z|rar|wasm|mp3|mp4|m4a|webm|mov|ogg|wav|jar|so|dylib|exe|dll|bin|dat)$/i;
const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|composer\.lock|go\.sum|Pipfile\.lock)$|\.lock$/;
// Looks like an address but ends in a file extension (logo@2x.png, name@1.0.css).
const FILE_EXT = /^(png|jpe?g|gif|webp|avif|ico|bmp|svg|css|scss|js|mjs|cjs|ts|tsx|jsx|json|map|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|ogg|pdf|html?|xml|txt|ya?ml|toml|lock|wasm|astro|vue|svelte|mdx)$/i;

// Addresses on one line that are not version pins, retina assets, ssh/scp remotes or URL credentials.
function* addresses(line) {
  for (const m of line.matchAll(emailRegex())) {
    const [local, domain] = m[0].split('@');
    const next = line[m.index + m[0].length];
    const afterNext = line[m.index + m[0].length + 1];
    if (next === ':' && afterNext !== undefined && !/\s/.test(afterNext)) continue; // user@host:path (scp form)
    if (line.slice(Math.max(0, m.index - 2), m.index) === '//') continue; // scheme://user@host
    if (local.toLowerCase() === 'git') continue; // git@host transport user
    if (/^\d+\.\d/.test(domain)) continue; // version shape: pkg@1.2.3-rc.beta (but 163.com is an address)
    if (FILE_EXT.test(domain.split('.').at(-1))) continue;
    yield m[0].toLowerCase();
  }
}

function expandHome(p, root) {
  if (p === '~' || p.startsWith('~/')) return join(homedir(), p.slice(1));
  return isAbsolute(p) ? p : resolve(root, p);
}

// Denylist terms with their 1-based line in the file, or null when the file does not exist.
function loadDenylist(root, cfgPath) {
  let text;
  try {
    text = readFileSync(expandHome(cfgPath, root), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new Error(`.guardrails/config.json: cannot read the denylist at publicText.denylistPath (${e.code ?? 'error'})`);
  }
  const terms = [];
  text.replace(/^﻿/, '').split(/\r?\n/).forEach((raw, i) => {
    const term = raw.trim();
    if (!term || term.startsWith('#')) return;
    const body = term.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('\\s+');
    terms.push({ line: i + 1, rx: new RegExp(`(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`, 'iu') });
  });
  return terms;
}

export async function run(root, opts = {}) {
  const cfg = opts.publicText ?? {};
  const extra = cfg.allowEmails ?? [];
  if (!Array.isArray(extra) || extra.some((a) => typeof a !== 'string')) throw new Error('.guardrails/config.json: publicText.allowEmails must be an array of strings');
  if (cfg.denylistPath !== undefined && (typeof cfg.denylistPath !== 'string' || !cfg.denylistPath)) throw new Error('.guardrails/config.json: publicText.denylistPath must be a non-empty string');
  const allowed = allowedAddresses({ authorEmail: { allow: [...(opts.authorEmail?.allow ?? []), ...extra] } });
  const exempt = (addr) => {
    const domain = addr.slice(addr.indexOf('@') + 1);
    return allowed.has(addr) || EXEMPT_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
  };

  let terms = [];
  if (opts.staged) {
    const list = loadDenylist(root, cfg.denylistPath ?? DEFAULT_DENYLIST);
    if (list === null) opts.log?.(`${RULE}: denylist not found, skipping denylist matching (set publicText.denylistPath)`);
    else if (!list.length) opts.log?.(`${RULE}: denylist has no terms`);
    else terms = list;
  }

  let tracked = null;
  if (!opts.staged) {
    try { tracked = new Set(git(root, ['ls-files', '-z']).split('\0')); } catch { /* not a git repo: scan the working tree */ }
  }
  const findings = [];
  for (const file of selectFiles(root, opts, (f) => !BINARY.test(f) && !LOCKFILE.test(f) && (!tracked || tracked.has(f)))) {
    const text = readSource(root, file, opts);
    if (text.includes('\0')) { if (opts.stats) opts.stats.scanned -= 1; continue; }
    text.split(/\r?\n/).forEach((line, i) => {
      for (const t of terms) if (t.rx.test(line)) findings.push({ rule: RULE, file, line: i + 1, msg: `text matches denylist line ${t.line}` });
      for (const addr of addresses(line)) {
        if (!exempt(addr)) { findings.push({ rule: RULE, file, line: i + 1, msg: 'email address in public text' }); break; }
      }
    });
  }
  return findings;
}
