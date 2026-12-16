import { pathExists, readSource, selectFiles } from '../lib/walk.mjs';

const RULE = 'GK-SINGLE-SOURCE';
const TEXT = /\.(ts|tsx|js|jsx|mjs|cjs|mts|astro|html|css|json|md|mdx|ya?ml|toml|txt)$/;

export async function run(root, opts = {}) {
  const cfg = opts.singleSource ?? {};
  const literals = cfg.literals ?? [];
  if (!Array.isArray(literals) || literals.some((l) => typeof l !== 'string' || !l)) {
    throw new Error('.guardrails/config.json: singleSource.literals must be an array of non-empty strings');
  }
  if (!literals.length) return [];
  if (typeof cfg.home !== 'string' || !cfg.home) throw new Error('.guardrails/config.json: singleSource.home is required when singleSource.literals is set');
  const home = cfg.home.replace(/^\.\//, '');
  const findings = [];
  if (!pathExists(root, home, opts)) {
    findings.push({ rule: RULE, file: '.guardrails/config.json', line: 1, msg: `home file ${home} does not exist, so nothing can own the literals` });
  }
  for (const file of selectFiles(root, opts, (f) => TEXT.test(f) && f !== home)) {
    readSource(root, file, opts).split('\n').forEach((text, i) => {
      // literals are identified by config position so values (often contact details) never reach the log
      literals.forEach((lit, n) => {
        if (text.includes(lit)) findings.push({ rule: RULE, file, line: i + 1, msg: `singleSource.literals[${n}] is defined in ${home} and must not be repeated here` });
      });
    });
  }
  return findings;
}
