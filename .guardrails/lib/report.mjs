export function format(f, entry) {
  if (!entry) throw new Error(`finding for unknown rule ${f.rule}`);
  const what = String(f.msg).replace(/\.\s*$/, '');
  return `[${f.rule}] ${f.file}:${f.line} — ${what}. Fix: ${entry.message}`;
}

export function exitWith(findings) {
  process.exit(findings.length ? 1 : 0);
}
