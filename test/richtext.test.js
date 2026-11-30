// Tests for text styles (bold, italic, underline, strikethrough): the saved form, drawing and reading the editing
// box back. Pure functions plus a tiny stand-in for DOM nodes, so no browser is needed. Run with: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOLD, ITALIC, UNDERLINE, STRIKE, normalizeRuns, sameRuns, segments, stylesAt, readNodes, trimEdit,
} from '../public/js/richtext.js';

// A stand-in for DOM nodes: dom('b', 'text', dom('br')) gives what readNodes needs (firstChild, nextSibling...).
function dom(tag, ...kids) {
  const node = { nodeType: 1, tagName: tag.toUpperCase(), style: {} };
  let prev = null;
  for (const kid of kids) {
    const child = typeof kid === 'string' ? { nodeType: 3, nodeValue: kid } : kid;
    if (prev) prev.nextSibling = child;
    else node.firstChild = child;
    prev = child;
  }
  return node;
}
const styled = (tag, style, ...kids) => Object.assign(dom(tag, ...kids), { style });
const read = (...kids) => readNodes(dom('div', ...kids));

// ---------------------------------------------------------------- saved form

test('normalizeRuns: a good list stays as it is', () => {
  assert.deepEqual(normalizeRuns([[0, 3, BOLD], [5, 9, ITALIC | UNDERLINE]], 12), [[0, 3, 1], [5, 9, 6]]);
});

test('normalizeRuns: anything that is not a usable list gives no styles at all', () => {
  for (const bad of [undefined, null, 'x', 5, {}, [], [[]], [['a', 'b', 'c']], [[1, 1, BOLD]], [[3, 1, BOLD]], [[0, 5, 0]], [[0, 5, 16]], [null], [[0, 5]]]) {
    assert.deepEqual(normalizeRuns(bad, 10), [], JSON.stringify(bad));
  }
  assert.deepEqual(normalizeRuns([[0, 3, BOLD]], 0), [], 'no text, nothing to style');
});

test('normalizeRuns: ranges are cut to the text, sorted, and overlapping styles add up', () => {
  assert.deepEqual(normalizeRuns([[-5, 3, BOLD]], 10), [[0, 3, 1]], 'a start before the text is cut');
  assert.deepEqual(normalizeRuns([[8, 99, BOLD]], 10), [[8, 10, 1]], 'an end after the text is cut');
  assert.deepEqual(normalizeRuns([[6, 8, ITALIC], [0, 2, BOLD]], 10), [[0, 2, 1], [6, 8, 2]], 'any order');
  assert.deepEqual(normalizeRuns([[0, 6, BOLD], [4, 9, ITALIC]], 10), [[0, 4, 1], [4, 6, 3], [6, 9, 2]], 'overlap');
  assert.deepEqual(normalizeRuns([[0, 5, BOLD], [5, 9, BOLD]], 10), [[0, 9, 1]], 'neighbours with the same styles are joined');
  assert.deepEqual(normalizeRuns([[0, 4, BOLD | 16 | 32]], 10), [[0, 4, 1]], 'unknown style bits are ignored');
  assert.deepEqual(normalizeRuns([['2', '5', '8']], 10), [[2, 5, 8]], 'numbers written as text still count');
});

test('normalizeRuns does not choke on a huge or broken list', () => {
  const many = Array.from({ length: 50_000 }, (_, i) => [i % 90, (i % 90) + 5, 1 << (i % 4)]);
  const out = normalizeRuns(many, 100);
  assert.ok(out.length <= 100 && out.every((r) => r[0] < r[1] && r[1] <= 100));
  assert.deepEqual(normalizeRuns([[Infinity, Infinity, 1], [NaN, 4, 1], [0, NaN, 1]], 10), []);
});

test('sameRuns', () => {
  assert.ok(sameRuns([], []));
  assert.ok(sameRuns([[0, 3, 1]], [[0, 3, 1]]));
  assert.ok(!sameRuns([[0, 3, 1]], [[0, 3, 2]]));
  assert.ok(!sameRuns([[0, 3, 1]], []));
});

// ---------------------------------------------------------------- drawing

test('segments cut the text at every change of style and cover all of it', () => {
  const runs = [[2, 5, BOLD], [7, 9, ITALIC]];
  assert.deepEqual(segments('0123456789', runs), [
    { start: 0, text: '01', styles: 0 },
    { start: 2, text: '234', styles: 1 },
    { start: 5, text: '56', styles: 0 },
    { start: 7, text: '78', styles: 2 },
    { start: 9, text: '9', styles: 0 },
  ]);
  assert.deepEqual(segments('abc', []), [{ start: 0, text: 'abc', styles: 0 }]);
  assert.deepEqual(segments('', []), []);
  assert.equal(segments('0123456789', runs).map((s) => s.text).join(''), '0123456789');
});

test('stylesAt gives the styles of one character', () => {
  const runs = [[2, 5, BOLD], [7, 9, ITALIC | STRIKE]];
  assert.deepEqual([0, 1, 2, 4, 5, 6, 7, 8, 9, 40].map((i) => stylesAt(runs, i)), [0, 0, 1, 1, 0, 0, 10, 10, 0, 0]);
  assert.equal(stylesAt([], 3), 0);
});

// ---------------------------------------------------------------- reading the editing box

test('readNodes: plain text and the four styles, nested or not', () => {
  assert.deepEqual(read('hello'), { t: 'hello', f: [] });
  assert.deepEqual(read('A ', dom('b', 'plain'), ' note ', dom('u', 'under'), dom('strike', 'cut'), dom('i', 'it')), {
    t: 'A plain note undercutit',
    f: [[2, 7, BOLD], [13, 18, UNDERLINE], [18, 21, STRIKE], [21, 23, ITALIC]],
  });
  assert.deepEqual(read(dom('b', 'x', dom('i', 'y'))), { t: 'xy', f: [[0, 1, BOLD], [1, 2, BOLD | ITALIC]] });
  assert.deepEqual(read(dom('strong', 'a'), dom('em', 'b'), dom('s', 'c'), dom('del', 'd'), dom('ins', 'e')), {
    t: 'abcde', f: [[0, 1, BOLD], [1, 2, ITALIC], [2, 4, STRIKE], [4, 5, UNDERLINE]],
  });
  assert.deepEqual(read(dom('b', 'a'), dom('b', 'b')), { t: 'ab', f: [[0, 2, BOLD]] }, 'two bold pieces side by side are one range');
});

test('readNodes: positions count UTF-16 units like JavaScript strings, emoji and diacritics included', () => {
  const { t, f } = read('😀 ', dom('b', 'Nguyễn'), ' Đường');
  assert.equal(t, '😀 Nguyễn Đường');
  assert.deepEqual(f, [[3, 9, BOLD]]);
  assert.equal(t.slice(f[0][0], f[0][1]), 'Nguyễn');
});

test('readNodes: a <br> is a line break, and one that only ends the last line adds nothing', () => {
  assert.equal(read('a', dom('br'), 'b').t, 'a\nb');
  assert.equal(read('a', dom('br')).t, 'a', 'the browser leaves one <br> at the end so the caret has a place');
  assert.equal(read('a', dom('br'), dom('br')).t, 'a\n', 'two of them are a real empty last line');
  assert.equal(read('a', dom('br'), dom('br'), 'b').t, 'a\n\nb', 'a blank line in the middle');
  assert.equal(read(dom('br')).t, '');
  assert.equal(read().t, '');
  assert.equal(read(dom('br'), 'b').t, '\nb');
});

test('readNodes: a newline inside a text node is a line break too (the box keeps white space as typed)', () => {
  assert.equal(read('one\ntwo\r\nthree').t, 'one\ntwo\nthree');
  assert.equal(read('five\n\n\n').t, 'five\n\n', 'two Enters at the end: the last newline is the placeholder');
});

test('readNodes: blocks (what Enter makes in some browsers) become lines', () => {
  assert.equal(read(dom('div', 'a'), dom('div', 'b')).t, 'a\nb');
  assert.equal(read('a', dom('div', 'b')).t, 'a\nb');
  assert.equal(read(dom('div', 'a'), 'b').t, 'a\nb');
  assert.equal(read(dom('div', 'a'), dom('div', dom('br')), dom('div', 'b')).t, 'a\n\nb', 'an empty block is an empty line');
  assert.equal(read(dom('div', 'a', dom('br'))).t, 'a');
  assert.equal(read(dom('p', dom('b', 'x')), dom('p', 'y')).t, 'x\ny');
});

test('readNodes: styles written as CSS count, and a "normal" cancels a style of the outside', () => {
  assert.deepEqual(read(styled('span', { fontWeight: '700' }, 'a')), { t: 'a', f: [[0, 1, BOLD]] });
  assert.deepEqual(read(styled('span', { fontWeight: 'bold' }, 'a')), { t: 'a', f: [[0, 1, BOLD]] });
  assert.deepEqual(read(styled('span', { fontWeight: '400' }, 'a')), { t: 'a', f: [] });
  assert.deepEqual(read(styled('span', { fontStyle: 'italic' }, 'a')), { t: 'a', f: [[0, 1, ITALIC]] });
  assert.deepEqual(read(styled('span', { textDecorationLine: 'underline line-through' }, 'a')), { t: 'a', f: [[0, 1, UNDERLINE | STRIKE]] });
  assert.deepEqual(read(dom('b', 'x', styled('span', { fontWeight: 'normal' }, 'y'), 'z')), { t: 'xyz', f: [[0, 1, BOLD], [2, 3, BOLD]] });
});

test('readNodes drops everything else (fonts, colours, links, scripts) and keeps the words', () => {
  const messy = read(
    styled('font', { color: 'red' }, 'red '),
    dom('a', 'link'),
    styled('span', { color: 'blue', fontSize: '40px', background: 'yellow' }, ' big'),
    dom('script', 'alert(1)'),
    dom('style', 'p{}'),
    dom('img'),
    dom('h1', 'title'),
  );
  assert.deepEqual(messy, { t: 'red link big\ntitle', f: [] });
});

// ---------------------------------------------------------------- finishing an edit

test('trimEdit removes trailing white space and leading blank lines and moves the styles with the text', () => {
  assert.deepEqual(trimEdit('hello  \n', []), { t: 'hello', f: [] });
  assert.deepEqual(trimEdit('\n\nhello', [[2, 7, BOLD]]), { t: 'hello', f: [[0, 5, BOLD]] });
  assert.deepEqual(trimEdit('a b  ', [[2, 5, ITALIC]]), { t: 'a b', f: [[2, 3, ITALIC]] }, 'a style that reached into the trimmed end is cut');
  assert.deepEqual(trimEdit('a   ', [[1, 4, BOLD]]), { t: 'a', f: [] }, 'a style that covered only the trimmed part is gone');
  assert.deepEqual(trimEdit('  x', []), { t: '  x', f: [] }, 'leading spaces stay (only leading newlines go), as before styles existed');
  assert.deepEqual(trimEdit('', []), { t: '', f: [] });
});
