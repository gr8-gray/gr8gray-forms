import { WORKFLOW_FILE, entriesDeep, get, isMap, isScalar, isSeq, parseYaml } from '../lib/yamlish.mjs';
import { pathExists, readSource, selectFiles } from '../lib/walk.mjs';

const RULE = 'GK-NODE-ENGINES';
const VERSION = /^v?(\d+)(?:\.(\d+|[x*]))?(?:\.(\d+|[x*]))?(?:[-+][\w.-]+)?$/i;

// [major, minor, patch]; parts that are absent or x/* become `fill`. Null when the text is not a plain version.
function parts(text, fill) {
  const m = VERSION.exec(text);
  return m && m.slice(1, 4).map((p) => (p === undefined || /[x*]/i.test(p) ? fill : Number(p)));
}
function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

// Whether version v matches one comparator such as ">=22", "^20.3.0", "~20.1", "20.x" or "*"; null when it is not understood.
function matches(v, comparator) {
  if (/^[x*]$/i.test(comparator)) return true;
  const [, op, text] = /^(>=|<=|>|<|=|\^|~)?(.*)$/.exec(comparator);
  const low = parts(text, 0);
  if (!low) return null;
  const high = parts(text, Infinity); // "20" covers all of 20.x.x
  if (op === '>=') return compare(v, low) >= 0;
  if (op === '>') return compare(v, high) > 0;
  if (op === '<') return compare(v, low) < 0;
  if (op === '<=') return compare(v, high) <= 0;
  if (op === '^') return compare(v, low) >= 0 && v[0] === low[0];
  if (op === '~') return compare(v, low) >= 0 && v[0] === low[0] && (high[1] === Infinity || v[1] === low[1]);
  return compare(v, low) >= 0 && compare(v, high) <= 0;
}

// Whether setup-node's `version` satisfies an engines range. "22" installs the newest 22.x, so it counts as the top of 22.
// Null when either side cannot be judged (lts/*, latest, expressions, ranges as the version).
export function satisfies(version, range) {
  const v = parts(version.trim(), Infinity);
  if (!v || v[0] === Infinity) return null;
  let unknown = false;
  for (const alternative of range.split('||')) {
    const text = alternative.trim().replace(/^(\S+)\s+-\s+(\S+)$/, '>=$1 <=$2').replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1');
    const results = (text || '*').split(/\s+/).map((c) => matches(v, c));
    if (results.every((r) => r === true)) return true;
    if (results.includes(null)) unknown = true;
  }
  return unknown ? null : false;
}

// Direct dependencies in a package-lock.json that state a Node range: [{ name, version, range }].
function directEngines(root, lockfile, opts) {
  if (!pathExists(root, lockfile, opts)) return [];
  const packages = JSON.parse(readSource(root, lockfile, opts)).packages ?? {};
  const own = packages[''] ?? {};
  return Object.keys({ ...own.dependencies, ...own.devDependencies })
    .map((name) => ({ name, version: packages[`node_modules/${name}`]?.version, range: packages[`node_modules/${name}`]?.engines?.node }))
    .filter((d) => typeof d.range === 'string');
}

// Every direct dependency counts, not only the tools a step names: a test config can start one (Playwright starting Wrangler).
export async function run(root, opts = {}) {
  const findings = [];
  for (const file of selectFiles(root, opts, (f) => WORKFLOW_FILE.test(f))) {
    const jobs = get(parseYaml(readSource(root, file, opts)), 'jobs');
    for (const { value: job } of isMap(jobs) ? jobs.entries : []) {
      const usesNpm = [...entriesDeep(job)].some((e) => e.key === 'run' && isScalar(e.value) && /\b(npm|npx)\b/.test(e.value.value));
      if (!usesNpm) continue;
      const steps = get(job, 'steps');
      for (const step of isSeq(steps) ? steps.items : []) {
        const uses = get(step, 'uses');
        const node = get(get(step, 'with'), 'node-version');
        if (!isScalar(uses) || !uses.value.startsWith('actions/setup-node@') || !isScalar(node)) continue;
        const lock = get(get(step, 'with'), 'cache-dependency-path');
        const lockfile = isScalar(lock) && !lock.lines ? lock.value.replace(/^\.\//, '') : 'package-lock.json';
        if (!/(^|\/)package-lock\.json$/.test(lockfile)) continue;
        const tooOld = directEngines(root, lockfile, opts).filter((d) => satisfies(node.value, d.range) === false);
        if (!tooOld.length) continue;
        const list = tooOld.map((d) => `${d.name} ${d.version} (needs ${d.range})`).join(', ');
        findings.push({ rule: RULE, file, line: node.line, msg: `node-version ${node.value} does not satisfy ${list}` });
      }
    }
  }
  return findings;
}
