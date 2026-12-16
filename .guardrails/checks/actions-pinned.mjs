import { WORKFLOW_FILE, entriesDeep, isScalar, parseYaml } from '../lib/yamlish.mjs';
import { readSource, selectFiles } from '../lib/walk.mjs';

const RULE = 'GK-ACTIONS-PINNED';
const SHA = /^[0-9a-f]{40}$/i;
const DIGEST = /@sha256:[0-9a-f]{64}$/i;

// Why a `uses:` value is not pinned, or null when it is.
function problem(uses) {
  if (uses.startsWith('./') || uses.includes('${{')) return null; // local action or expression
  if (uses.startsWith('docker://')) return DIGEST.test(uses) ? null : 'is a docker image without a @sha256 digest';
  const at = uses.lastIndexOf('@');
  if (at < 0) return 'has no @ref, so it floats with the default branch';
  return SHA.test(uses.slice(at + 1)) ? null : 'is not pinned to a 40-character commit SHA';
}

export async function run(root, opts = {}) {
  const findings = [];
  for (const file of selectFiles(root, opts, (f) => WORKFLOW_FILE.test(f))) {
    for (const e of entriesDeep(parseYaml(readSource(root, file, opts)))) {
      if (e.key !== 'uses' || !isScalar(e.value) || e.value.lines) continue;
      const why = problem(e.value.value.trim());
      if (why) findings.push({ rule: RULE, file, line: e.line, msg: `uses: ${e.value.value.trim()} ${why}` });
    }
  }
  return findings;
}
