// Finds how a script uses its arguments, to catch the mistakes that let a
// value become more than a value. It follows quotes, $(...), comments, and
// here-documents. It is a check for mistakes, not a shell parser: what it
// does not flag is not proven safe.

const KEYWORDS = String.raw`(?:(?:then|do|else|elif|if|while|until|!|\{|command|builtin|exec|sudo(?:\s+-\S+)*|[A-Za-z_]\w*=\S*)\s+)*`;
const EVAL = new RegExp(`^\\s*${KEYWORDS}eval\\s`, 'u');
const INTERPRETER = /(?:^|[\s/])(?:(?:ba|da|z|k|fi|a)?sh\s+(?:-\S+\s+)*?-[A-Za-z]*c|python[\d.]*\s+(?:-\S+\s+)*?-c|(?:perl|ruby|node)\s+(?:-\S+\s+)*?-[A-Za-z]*[eE]|php\s+(?:-\S+\s+)*?-r)\s+/u;

// Whether text that follows `sh -c` is still in its first word, the code.
// Later words are plain values to that code.
function inFirstWord(rest) {
  return !/\s/u.test(rest.replace(/'[^']*'|"(?:\\[\s\S]|[^"\\])*"/gu, 'x').split(/["']/u)[0]);
}

function runsAsCode(segment) {
  if (EVAL.test(segment)) return true;
  const found = INTERPRETER.exec(segment);
  return found !== null && inFirstWord(segment.slice(found.index + found[0].length));
}

// Each use of a variable: its name, whether it is `quoted` (in double quotes
// or a here-document, so it stays one word), `literal` (in single quotes, so
// it is not replaced at all), and whether it is run as `code`.
export function variableUses(script) {
  const uses = [];
  // One entry per nested $( ... ), each with quotes of its own.
  const stack = [{ quote: null, depth: 0, start: 0 }];
  const documents = [];
  const reference = /\$(?:([A-Za-z_]\w*)|\{[#!]?([A-Za-z_]\w*))/uy;
  let i = 0;
  while (i < script.length) {
    const top = stack.at(-1);
    const char = script[i];
    if (char === '$') {
      reference.lastIndex = i;
      const found = reference.exec(script);
      if (found) {
        const literal = top.quote === "'";
        uses.push({
          name: found[1] ?? found[2], literal, quoted: top.quote === '"',
          code: !literal && stack.some(level => runsAsCode(script.slice(level.start, i)))
        });
        i = reference.lastIndex;
        continue;
      }
    }
    if (top.quote === "'") {
      if (char === "'") top.quote = null;
      i++;
      continue;
    }
    if (char === '\\') { i += 2; continue; }
    if (script.startsWith('$(', i)) {
      stack.push({ quote: null, depth: 0, start: i + 2 });
      i += 2;
      continue;
    }
    if (char === '"') { top.quote = top.quote ? null : '"'; i++; continue; }
    if (top.quote) { i++; continue; }
    if (char === "'") { top.quote = "'"; i++; continue; }
    if (char === '#' && (i === 0 || /[\s;&|()]/u.test(script[i - 1]))) {
      while (i < script.length && script[i] !== '\n') i++;
      continue;
    }
    const document = script.startsWith('<<', i) && !script.startsWith('<<<', i) ? /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|(\\?)([\w.-]+))/u.exec(script.slice(i, i + 200)) : null;
    if (document) {
      const [all, tabs, single, double, escaped, bare] = document;
      documents.push({ end: single ?? double ?? bare, tabs: Boolean(tabs), literal: Boolean(single ?? double ?? escaped) });
      i += all.length;
      continue;
    }
    if (script.startsWith('<<<', i)) { i += 3; continue; }
    if (char === '(') { top.depth++; top.start = i + 1; }
    else if (char === ')') {
      if (top.depth) { top.depth--; top.start = i + 1; }
      else if (stack.length > 1) stack.pop();
    } else if (/[;&|\n]/u.test(char)) top.start = i + 1;
    i++;
    if (char === '\n') {
      for (const { end, tabs, literal } of documents.splice(0)) {
        while (i < script.length) {
          const stop = script.indexOf('\n', i);
          const line = script.slice(i, stop < 0 ? undefined : stop);
          i = stop < 0 ? script.length : stop + 1;
          if ((tabs ? line.replace(/^\t+/u, '') : line) === end) break;
          for (const [, plain, braced] of line.matchAll(/(?<!\\)\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*))/gu)) {
            uses.push({ name: plain ?? braced, literal, quoted: !literal, code: false });
          }
        }
      }
      top.start = i;
    }
  }
  return uses;
}
