// Minimal YAML reader for GitHub workflow files: block maps and lists, plain/quoted scalars, block scalars (| and >),
// comments, CRLF and BOM, with 1-based line numbers. Flow collections ([..], {..}) come back as raw scalar text;
// aliases (*a), tags and multi-line plain scalars are not interpreted. Never throws on odd input.
//
// Nodes: { kind: 'map', entries: [{ key, line, value }] } | { kind: 'seq', items } | { kind: 'scalar', value, line, lines? }
// (lines is set for block scalars: [{ text, line }]). Missing values are null.

// Removes a trailing " # comment" that is outside quotes.
function stripComment(s) {
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (q === '"' && c === '\\') i++;
      else if (c === q) {
        if (q === "'" && s[i + 1] === "'") i++;
        else q = null;
      }
    } else if ((c === '"' || c === "'") && /(^|[:\-,[{])\s*$/.test(s.slice(0, i))) q = c;
    else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
  }
  return s;
}

function unquote(v) {
  if (v.length >= 2 && v[0] === '"' && v.at(-1) === '"') return v.slice(1, -1).replace(/\\(["\\])/g, '$1');
  if (v.length >= 2 && v[0] === "'" && v.at(-1) === "'") return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

// "key: rest" -> { key, rest } or null when the text is not a mapping entry.
function splitKey(t) {
  if (t[0] === '"' || t[0] === "'") {
    const q = t[0];
    let j = 1;
    while (j < t.length && !(t[j] === q && !(q === '"' && t[j - 1] === '\\'))) j++;
    const after = t.slice(j + 1).trimStart();
    return after[0] === ':' && (after.length === 1 || /\s/.test(after[1])) ? { key: t.slice(1, j), rest: after.slice(1).trim() } : null;
  }
  if (/^[[{]/.test(t)) return null;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === ':' && (i + 1 === t.length || /\s/.test(t[i + 1]))) return i === 0 ? null : { key: t.slice(0, i).trimEnd(), rest: t.slice(i + 1).trim() };
  }
  return null;
}

// Single-line flow collection ({a: b, c: [x, y]}) as map/seq nodes, or null when it is not well formed (e.g. unbalanced).
function parseFlow(text, n) {
  let i = 0;
  const ws = () => { while (i < text.length && /\s/.test(text[i])) i++; };
  const bad = () => { throw new SyntaxError('flow'); };
  function atom(stops) {
    ws();
    const q = text[i];
    if (q === '"' || q === "'") {
      let j = i + 1;
      while (j < text.length && !(text[j] === q && !(q === '"' && text[j - 1] === '\\'))) j++;
      if (j >= text.length) bad();
      const v = unquote(text.slice(i, j + 1));
      i = j + 1;
      return v;
    }
    const start = i;
    while (i < text.length && !stops.includes(text[i])) {
      if (text.startsWith('${{', i)) { const end = text.indexOf('}}', i); if (end < 0) bad(); i = end + 2; } else i++;
    }
    return text.slice(start, i).trim();
  }
  function value() {
    ws();
    if (text[i] === '{') {
      i++;
      const entries = [];
      for (;;) {
        ws();
        if (text[i] === '}') { i++; return { kind: 'map', entries }; }
        const key = atom(':,}');
        ws();
        if (text[i] !== ':') bad();
        i++;
        entries.push({ key, line: n, value: value() });
        ws();
        if (text[i] === ',') i++;
        else if (text[i] !== '}') bad();
      }
    }
    if (text[i] === '[') {
      i++;
      const items = [];
      for (;;) {
        ws();
        if (text[i] === ']') { i++; return { kind: 'seq', items }; }
        items.push(value());
        ws();
        if (text[i] === ',') i++;
        else if (text[i] !== ']') bad();
      }
    }
    return { kind: 'scalar', value: atom(',}]'), line: n };
  }
  try {
    const v = value();
    ws();
    return i === text.length ? v : null;
  } catch {
    return null;
  }
}

const isSeqItem = (t) => /^-(\s|$)/.test(t);

export function parseYaml(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).map((raw, i) => {
    const indent = raw.length - raw.trimStart().length;
    const t = stripComment(raw).trim();
    return { raw, n: i + 1, indent, text: t, skip: !t || t === '---' || t === '...' };
  });
  let pos = 0;
  const peek = () => {
    while (pos < lines.length && lines[pos].skip) pos++;
    return lines[pos];
  };

  function scalar(v, n) {
    if (v[0] === '{' || v[0] === '[') {
      const flow = parseFlow(v, n);
      if (flow) return flow;
    }
    return { kind: 'scalar', value: unquote(v), line: n };
  }

  function blockScalar(parentIndent) {
    const out = [];
    while (pos < lines.length && (!lines[pos].raw.trim() || lines[pos].indent > parentIndent)) out.push(lines[pos++]);
    while (out.length && !out.at(-1).raw.trim()) out.pop();
    const first = out.find((l) => l.raw.trim());
    const base = first ? first.indent : 0;
    const body = out.map((l) => ({ text: l.raw.slice(Math.min(base, l.indent)).replace(/\s+$/, ''), line: l.n }));
    return { kind: 'scalar', value: body.map((b) => b.text).join('\n'), line: first ? first.n : (out[0]?.n ?? 0), lines: body.filter((b) => b.text) };
  }

  function parseNode(minIndent) {
    const l = peek();
    if (!l || l.indent < minIndent) return null;
    if (isSeqItem(l.text)) return parseSeq(l.indent);
    if (splitKey(l.text)) return parseMap(l.indent);
    pos++;
    return scalar(l.text, l.n);
  }

  function parseMap(indent) {
    const entries = [];
    for (;;) {
      const l = peek();
      if (!l || l.indent < indent) break;
      if (l.indent > indent || !splitKey(l.text)) { pos++; continue; } // stray continuation line
      const { key, rest: raw } = splitKey(l.text);
      const rest = raw.replace(/^&\S+\s*/, ''); // anchor name: the value (or the nested block) is what matters
      pos++;
      let value = null;
      if (rest === '') {
        const next = peek();
        if (next && next.indent > indent) value = parseNode(indent + 1);
        else if (next && next.indent === indent && isSeqItem(next.text)) value = parseSeq(indent);
      } else if (/^[|>][+-]?\d?$/.test(rest)) value = blockScalar(indent);
      else value = scalar(rest, l.n);
      entries.push({ key, line: l.n, value });
    }
    return { kind: 'map', entries };
  }

  function parseSeq(indent) {
    const items = [];
    for (;;) {
      const l = peek();
      if (!l || l.indent !== indent || !isSeqItem(l.text)) break;
      const after = l.text.slice(1).replace(/^(\s*)&\S+(?=\s|$)/, '$1');
      const rest = after.trimStart();
      if (!rest) {
        pos++;
        const next = peek();
        items.push(next && next.indent > indent ? parseNode(indent + 1) : null);
        continue;
      }
      // Re-seat the line as if the dash were whitespace so "- key: v" opens a map at the key's column.
      const shifted = indent + 1 + (after.length - rest.length);
      lines[pos] = { ...l, indent: shifted, text: rest, raw: ' '.repeat(shifted) + rest };
      items.push(parseNode(shifted));
    }
    return { kind: 'seq', items };
  }

  return parseNode(0);
}

export const isMap = (n) => n?.kind === 'map';
export const isSeq = (n) => n?.kind === 'seq';
export const isScalar = (n) => n?.kind === 'scalar';
export const get = (n, key) => (isMap(n) ? n.entries.find((e) => e.key === key)?.value ?? null : null);

// Every { key, line, value } entry in the tree, depth first.
export function* entriesDeep(n) {
  if (isMap(n)) for (const e of n.entries) { yield e; yield* entriesDeep(e.value); }
  else if (isSeq(n)) for (const i of n.items) yield* entriesDeep(i);
}

// Workflow files the YAML-based checks look at.
export const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
