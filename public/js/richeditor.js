// The text box of a note while it is being edited: a small rich-text field with four styles (bold, italic,
// underline, strikethrough), so the styles show while you type, as in any word processor.
//
// The box is a contenteditable element: the browser does the editing (caret, selection, input methods such as
// Telex and VNI, spell checking, undo). This file only
//   - fills the box from a note's saved text and styles,
//   - keeps Enter and paste simple (a plain line break, plain text),
//   - runs the style commands, from the small bar and from the keyboard,
//   - reads the box back into `{ t, f }`. richtext.js does that and, on the way, throws away whatever the box
//     must not hold (fonts, colours, links and sizes a drag or a paste could have brought in).
//
// `document.execCommand` is old and marked obsolete, but it is the only way to style a selection while keeping the
// browser's own undo history, and every browser (and WebView) keeps it. It is used for four commands only.

import { h } from './util.js';
import { t } from './i18n.js';
import { BOLD, ITALIC, UNDERLINE, STRIKE, segments, wrapStyles, readNodes, trimEdit } from './richtext.js';

const STYLES = [
  { name: 'bold', flag: BOLD, command: 'bold', key: 'b', title: 'fmt.bold', glyph: 'B' },
  { name: 'italic', flag: ITALIC, command: 'italic', key: 'i', title: 'fmt.italic', glyph: 'I' },
  { name: 'underline', flag: UNDERLINE, command: 'underline', key: 'u', title: 'fmt.underline', glyph: 'U' },
  { name: 'strike', flag: STRIKE, command: 'strikeThrough', key: 'x', title: 'fmt.strike', glyph: 'S', shift: true },
];

// Fill the box: styled pieces of text, a <br> for every line break.
function fill(el, text, runs) {
  const frag = document.createDocumentFragment();
  for (const seg of segments(text, runs)) {
    seg.text.split('\n').forEach((piece, i) => {
      if (i) frag.append(document.createElement('br'));
      if (piece) frag.append(wrapStyles(seg.styles, document.createTextNode(piece)));
    });
  }
  if (text.endsWith('\n')) frag.append(document.createElement('br')); // so the caret has a place on the last, empty line
  el.replaceChildren(frag);
}

function putCaretAtEnd(el) {
  el.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

// Insert plain text at the caret, one line at a time, so line breaks become <br> and the undo history stays whole.
function insertPlain(text) {
  text.split('\n').forEach((line, i) => {
    if (i) document.execCommand('insertLineBreak');
    if (line) document.execCommand('insertText', false, line);
  });
}

/**
 * options: text, runs (canonical style list of the text), placeholder, label (for screen readers), onDone (called
 * when the owner presses Esc or Ctrl+Enter).
 * Returns { el, bar, read, format, focusEnd, destroy }: `el` is the box, `bar` the small bar of style buttons (the
 * caller puts both into the note), `read()` gives `{ t, f }` as finishing an edit would save it.
 */
export function createRichEditor({ text, runs, placeholder, label, onDone }) {
  const el = h('div', { class: 'editor', role: 'textbox', 'aria-multiline': 'true', 'aria-label': label });
  el.contentEditable = 'true';
  el.dataset.placeholder = placeholder;
  fill(el, text, runs);

  const bar = h('div', { class: 'fmtbar', role: 'toolbar', 'aria-label': t('fmt.aria') },
    STYLES.map((s) => h('button', {
      type: 'button',
      class: `tbtn fmt fmt-${s.name}`,
      dataset: { fmt: s.name },
      title: t(s.title),
      'aria-label': t(s.title),
      'aria-pressed': 'false',
    }, h('span', { class: 'fmt-glyph' }, s.glyph))));

  // Which styles apply at the caret or to the selection: lights up the buttons.
  function refresh() {
    for (const s of STYLES) {
      let on = false;
      try { on = document.queryCommandState(s.command); } catch { on = false; }
      const button = bar.querySelector(`[data-fmt="${s.name}"]`);
      button.classList.toggle('on', on);
      button.setAttribute('aria-pressed', String(on));
    }
  }
  const onSelection = () => {
    if (document.activeElement === el) refresh();
  };
  document.addEventListener('selectionchange', onSelection);

  function format(name) {
    const style = STYLES.find((s) => s.name === name);
    if (!style) return;
    el.focus({ preventScroll: true });
    document.execCommand('styleWithCSS', false, false); // <b>, <i>, <u>, <strike> rather than style attributes
    document.execCommand(style.command);
    refresh();
  }

  bar.addEventListener('click', (e) => {
    const button = e.target.closest?.('[data-fmt]');
    if (!button) return;
    e.preventDefault();
    format(button.dataset.fmt);
  });

  el.addEventListener('keydown', (e) => {
    if (e.isComposing) return; // mid-composition in an input method (Telex, VNI, Pinyin...): let it handle Esc/Enter
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onDone?.();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (mod) onDone?.();
      else document.execCommand('insertLineBreak');
    } else if (mod && !e.altKey) {
      const style = STYLES.find((s) => s.key === e.key.toLowerCase() && !!s.shift === e.shiftKey);
      if (style) {
        e.preventDefault();
        format(style.name);
      }
    }
  });

  // Paste is always plain text: formatting from other programs is not wanted on a note.
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    const pasted = (e.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n');
    if (pasted) insertPlain(pasted);
  });

  // After deleting everything the browser may leave one <br> behind, which hides the placeholder.
  el.addEventListener('input', () => {
    if (el.childNodes.length === 1 && el.firstChild.nodeName === 'BR') el.replaceChildren();
  });

  return {
    el,
    bar,
    read: () => {
      const { t: raw, f } = readNodes(el);
      return trimEdit(raw, f);
    },
    format,
    focusEnd: () => {
      putCaretAtEnd(el);
      refresh();
    },
    destroy: () => {
      document.removeEventListener('selectionchange', onSelection);
      bar.remove();
    },
  };
}
