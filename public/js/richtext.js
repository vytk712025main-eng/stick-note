// Text styles inside a note: bold, italic, underline and strikethrough on parts of the text.
//
// How they are saved. A note keeps its text exactly as it was typed in `t`, so search, copy and every version that
// does not know about styles see plain text. Only when something is styled does the note also carry `f`, a list of
// ranges: [[start, end, styles], ...]. `start` and `end` count UTF-16 code units of `t` (JavaScript string positions,
// `end` excluded) and `styles` is a sum of BOLD, ITALIC, UNDERLINE and STRIKE. A note that was never styled has no `f`
// at all, so it is saved byte for byte as it was before styles existed.
//
// This file is pure logic plus two small DOM helpers that only touch the DOM when called, so the rest can be tested in
// Node. The editing box itself is richeditor.js; noteview.js draws styled notes with `segments` and `wrapStyles`.

export const BOLD = 1;
export const ITALIC = 2;
export const UNDERLINE = 4;
export const STRIKE = 8;
export const ALL_STYLES = BOLD | ITALIC | UNDERLINE | STRIKE;

// The element that draws each style, innermost first.
const STYLE_ELEMENTS = [[BOLD, 'b'], [ITALIC, 'i'], [UNDERLINE, 'u'], [STRIKE, 's']];

// ---------------------------------------------------------------- saved form

/**
 * Bring a style list to its canonical form for a text of `length` characters: sorted, no overlaps, neighbours with the
 * same styles joined, nothing outside the text, only known styles. Anything that is not a usable list gives `[]`, so
 * a damaged or hand-edited `f` can never break a note: it just shows as plain text.
 */
export function normalizeRuns(raw, length) {
  if (!Array.isArray(raw) || raw.length === 0 || !(length > 0)) return [];
  // One counter per style, so overlapping ranges simply add their styles together.
  const diff = STYLE_ELEMENTS.map(() => new Int32Array(length + 1));
  let any = false;
  for (const range of raw) {
    if (!Array.isArray(range)) continue;
    const start = Math.max(0, Math.floor(Number(range[0])));
    const end = Math.min(length, Math.floor(Number(range[1])));
    const styles = Number(range[2]) & ALL_STYLES;
    if (!(end > start) || !styles) continue;
    STYLE_ELEMENTS.forEach(([flag], i) => {
      if (!(styles & flag)) return;
      diff[i][start] += 1;
      diff[i][end] -= 1;
      any = true;
    });
  }
  if (!any) return [];
  const open = STYLE_ELEMENTS.map(() => 0);
  const out = [];
  let from = 0;
  let current = 0;
  for (let i = 0; i <= length; i++) {
    let styles = 0;
    if (i < length) {
      STYLE_ELEMENTS.forEach(([flag], k) => {
        open[k] += diff[k][i];
        if (open[k] > 0) styles |= flag;
      });
    }
    if (styles === current) continue;
    if (current) out.push([from, i, current]);
    from = i;
    current = styles;
  }
  return out;
}

/** Two canonical style lists, are they the same? */
export function sameRuns(a, b) {
  if (a.length !== b.length) return false;
  return a.every((r, i) => r[0] === b[i][0] && r[1] === b[i][1] && r[2] === b[i][2]);
}

// ---------------------------------------------------------------- drawing

/** The text cut wherever the styles change: [{ start, text, styles }] covering all of it. `runs` must be canonical. */
export function segments(text, runs) {
  const out = [];
  let pos = 0;
  for (const [start, end, styles] of runs) {
    if (start > pos) out.push({ start: pos, text: text.slice(pos, start), styles: 0 });
    out.push({ start, text: text.slice(start, end), styles });
    pos = end;
  }
  if (pos < text.length) out.push({ start: pos, text: text.slice(pos), styles: 0 });
  return out;
}

/** The styles in force at character `index` (0 when none). `runs` must be canonical. */
export function stylesAt(runs, index) {
  for (const [start, end, styles] of runs) {
    if (index >= start && index < end) return styles;
    if (start > index) break;
  }
  return 0;
}

/** Wrap a DOM node in the elements that draw `styles` (<b>, <i>, <u>, <s>). With no style the node comes back as is. */
export function wrapStyles(styles, node) {
  let out = node;
  for (const [flag, tag] of STYLE_ELEMENTS) {
    if (!(styles & flag)) continue;
    const el = document.createElement(tag);
    el.append(out);
    out = el;
  }
  return out;
}

// ---------------------------------------------------------------- reading the editing box back

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;
const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGURE', 'FOOTER', 'FORM',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TR', 'UL',
]);
const SKIPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT']);

const isBoldWeight = (weight) => /^(bold|bolder)$/i.test(weight) || Number(weight) >= 600;

// The styles an element adds to (or, for font-weight / font-style set to normal, removes from) what it sits in.
function stylesOf(el, tag, inherited) {
  let styles = inherited;
  if (tag === 'B' || tag === 'STRONG') styles |= BOLD;
  else if (tag === 'I' || tag === 'EM') styles |= ITALIC;
  else if (tag === 'U' || tag === 'INS') styles |= UNDERLINE;
  else if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') styles |= STRIKE;
  const css = el.style;
  if (css) {
    if (css.fontWeight) styles = isBoldWeight(String(css.fontWeight)) ? styles | BOLD : styles & ~BOLD;
    if (css.fontStyle) styles = /italic|oblique/i.test(css.fontStyle) ? styles | ITALIC : styles & ~ITALIC;
    const decoration = `${css.textDecorationLine || ''} ${css.textDecoration || ''}`;
    if (/underline/i.test(decoration)) styles |= UNDERLINE;
    if (/line-through/i.test(decoration)) styles |= STRIKE;
  }
  return styles;
}

/**
 * Read an editing box (anything with `firstChild`, `nextSibling`, `nodeType`, `nodeValue` and `tagName`, so a test
 * can use a stand-in) into `{ t, f }`: the text and its style ranges. Only the four styles and the line structure
 * survive; fonts, colours, links, sizes and every other tag a paste or a drag could have brought in are dropped
 * and their text kept. A line break is a <br> or the start of a block (a <div> or <p>); a <br> that merely ends
 * the last line (the browser puts one there so the caret has somewhere to stand) adds nothing.
 */
export function readNodes(root) {
  const lines = [];
  let line = []; // [{ text, styles }] of the line being read
  const endLine = () => {
    lines.push(line);
    line = [];
  };
  const walk = (parent, inherited) => {
    for (let node = parent.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === TEXT_NODE) {
        const pieces = String(node.nodeValue ?? '').split(/\r\n|\r|\n/);
        pieces.forEach((piece, i) => {
          if (i) endLine(); // a newline inside text counts as a line break (the box keeps white space as typed)
          if (piece) line.push({ text: piece, styles: inherited });
        });
      } else if (node.nodeType === ELEMENT_NODE) {
        const tag = String(node.tagName).toUpperCase();
        if (tag === 'BR') {
          endLine();
        } else if (!SKIPPED_TAGS.has(tag)) {
          const styles = stylesOf(node, tag, inherited);
          if (BLOCK_TAGS.has(tag)) {
            if (line.length) endLine(); // a block starts on a new line
            walk(node, styles);
            if (line.length) endLine();
          } else {
            walk(node, styles);
          }
        }
      }
    }
  };
  walk(root, 0);
  if (line.length) endLine();

  let t = '';
  const raw = [];
  lines.forEach((parts, i) => {
    if (i) t += '\n';
    for (const part of parts) {
      if (part.styles) raw.push([t.length, t.length + part.text.length, part.styles]);
      t += part.text;
    }
  });
  return { t, f: normalizeRuns(raw, t.length) };
}

/**
 * What finishing an edit does to the text: trailing white space and leading blank lines go. The style ranges are
 * moved and cut to match. Returns `{ t, f }`.
 */
export function trimEdit(text, runs) {
  const end = text.replace(/\s+$/, '').length;
  const body = text.slice(0, end);
  const lead = body.length - body.replace(/^\n+/, '').length;
  const t = body.slice(lead);
  const shifted = runs.map(([start, stop, styles]) => [start - lead, Math.min(stop, end) - lead, styles]);
  return { t, f: normalizeRuns(shifted, t.length) };
}
