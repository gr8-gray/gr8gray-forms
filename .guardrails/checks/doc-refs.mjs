import { dirname, posix } from 'node:path';
import { lineOf, splitJs } from '../lib/jsmask.mjs';
import { pathExists, readSource, selectFiles } from '../lib/walk.mjs';

const RULE = 'GK-DOC-REFS';
const FILES = /\.(md|ts|tsx|js|jsx|mjs|cjs|mts|astro|html)$/;
const JS_LIKE = /\.(ts|tsx|js|jsx|mjs|cjs|mts|astro)$/;
const EXT = 'md|mdx|ts|tsx|js|jsx|mjs|cjs|astro|json|ya?ml|toml|css|html|txt|sh';
const PATH = String.raw`(?:\.{1,2}\/)*(?:[\w@.-]+\/)*[\w@-][\w@.-]*`;
const PATTERNS = [
  new RegExp(String.raw`\bsee\s+\`?(${PATH}\.(?:${EXT}))\b`, 'gi'),                       // see <path>
  new RegExp(String.raw`\`(${PATH}\.mdx?)(?:#[^\`]*)?\``, 'g'),                            // `<path>.md`
  new RegExp(String.raw`(?<![\w@./~$-])((?:\.{1,2}\/)*(?:[\w@.-]+\/)*(?:CLAUDE|AGENTS|README)\.md|docs\/[\w@./-]*[\w@-])`, 'g'), // bare
];

// Blank out URLs so their paths are not mistaken for repo references.
// Also splits `A.md/B.md` alternatives into two references.
const stripUrls = (text) => text.replace(/(\.mdx?)\/(?=[\w@./-]*\.mdx?\b)/g, '$1 ').replace(/(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.)[^\s)>\]'"`]*/gi, (m) => ' '.repeat(m.length));
const htmlComments = (text) => text.replace(/<!--[\s\S]*?-->|[^]/g, (m) => (m.startsWith('<!--') ? m : m === '\n' ? m : ' '));

function referenceText(file, source) {
  if (file.endsWith('.md')) return source;
  let out = '';
  if (JS_LIKE.test(file)) out = splitJs(source).comments;
  if (/\.(astro|html)$/.test(file)) {
    const html = htmlComments(source);
    out = out ? out.split('').map((c, i) => (c === ' ' || c === '\n' ? html[i] : c)).join('') : html;
  }
  return out;
}

export async function run(root, opts = {}) {
  const findings = [];
  for (const file of selectFiles(root, opts, (f) => FILES.test(f))) {
    const text = stripUrls(referenceText(file, readSource(root, file, opts)));
    const seen = new Set();
    for (const re of PATTERNS) {
      for (const m of text.matchAll(re)) {
        const path = m[1].replace(/[.]+$/, '');
        const after = text[m.index + m[0].length];
        if (after && '*{<$['.includes(after)) continue;
        // a bare name with a non-markdown extension ("Node.js") is a product name unless backticked or a real path
        if (re === PATTERNS[0] && !/\.mdx?$/.test(path) && !path.includes('/') && !m[0].includes('`')) continue;
        const key = `${m.index + m[0].indexOf(m[1])}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (pathExists(root, path, opts) || pathExists(root, posix.join(dirname(file), path), opts)) continue;
        findings.push({ rule: RULE, file, line: lineOf(text, m.index), msg: `${path} is referenced but does not exist (relative to the repo root or this file)` });
      }
    }
  }
  return findings.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
}
