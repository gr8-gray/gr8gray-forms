// Splits JS-like source (js/ts/jsx/tsx/astro) into two same-length copies:
//   code: comments blanked, string/template/regex contents blanked (delimiters kept)
//   comments: only comment text kept
// Newlines are preserved in both, so an index maps to the same line in all three strings.
// Regex-based: strings never span a line (an apostrophe in JSX/HTML text only blanks the rest of its line).
const REGEX_AFTER = new Set('(,=:[!&|?{};');

export function splitJs(src) {
  const n = src.length;
  const code = src.split('').map((c) => (c === '\n' || c === '\r' ? c : ' ')); // UTF-16 units, matching the scanner's indexes
  const com = code.slice();
  const stack = []; // brace depths saved while inside a template ${ }
  let depth = 0;
  let prev = ''; // last significant code char
  let i = 0;

  const template = () => { // scans template text starting after the opening backtick or a closing }
    while (i < n) {
      const c = src[i];
      if (c === '\\') i += 2;
      else if (c === '`') { code[i++] = '`'; prev = '`'; return; }
      else if (c === '$' && src[i + 1] === '{') { stack.push(depth); depth = 0; i += 2; prev = '{'; return; }
      else i++;
    }
  };

  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') { if (src[i] !== '\r') com[i] = src[i]; i++; }
    } else if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      for (; i < stop; i++) if (src[i] !== '\n' && src[i] !== '\r') com[i] = src[i];
    } else if (c === '"' || c === "'") {
      code[i++] = c;
      while (i < n && src[i] !== c && src[i] !== '\n') i += src[i] === '\\' ? 2 : 1;
      if (src[i] === c) code[i++] = c;
      prev = c;
    } else if (c === '`') {
      code[i++] = '`';
      template();
    } else if (c === '/' && (prev === '' || REGEX_AFTER.has(prev))) {
      code[i++] = '/';
      let cls = false;
      while (i < n && src[i] !== '\n' && (cls || src[i] !== '/')) {
        if (src[i] === '\\') i++;
        else if (src[i] === '[') cls = true;
        else if (src[i] === ']') cls = false;
        i++;
      }
      if (src[i] === '/') code[i++] = '/';
      prev = '/';
    } else {
      if (c === '{') depth++;
      else if (c === '}') {
        if (depth === 0 && stack.length) { depth = stack.pop(); i++; template(); continue; }
        depth--;
      }
      code[i] = c;
      if (!/\s/.test(c)) prev = c;
      i++;
    }
  }
  return { code: code.join(''), comments: com.join('') };
}

export const lineOf = (text, index) => {
  let n = 1;
  for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) n++;
  return n;
};

// Blanks <!-- --> comments (same length, newlines kept) for markup files.
export const blankHtmlComments = (src) => src.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\r\n]/g, ' '));

const blank = (s) => s.replace(/[^\r\n]/g, ' ');

// Blanks JS comments (same length, newlines kept).
export function blankComments(src) {
  const { comments } = splitJs(src);
  return src.split('').map((c, i) => (comments[i] === c && !/\s/.test(c) ? ' ' : c)).join('');
}

// Blanks the frontmatter block (between the leading --- fences) of an .astro file.
export const blankFrontmatter = (src) => src.replace(/^(\s*---[ \t]*\r?\n)([\s\S]*?)(\r?\n---)/, (_, a, b, c) => a + blank(b) + c);
