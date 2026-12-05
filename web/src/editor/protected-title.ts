import { EditorState, type ChangeSpec, type Extension, type Text, type Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { ySyncAnnotation } from 'y-codemirror.next';

const LEADING_H1 = /^#\s+\S/;
/** A heading marker with its text erased: `#`, `# ` (not `## Sub`). */
const EMPTY_H1 = /^#[ \t]*$/;

/**
 * Gives the document its structural H1 back without touching the rest of the
 * markdown. The H1 counts when it is the first NON-BLANK line — the server's
 * own title rule (storage.ts findH1LineIndex): front matter often leaves a
 * blank line above the heading, and putting another `# Title` on top of such a
 * page duplicated it (Docusaurus pages, docs-as-code test 14.10.2026).
 */
export function missingTitleChange(doc: Text, title: string): ChangeSpec | undefined {
  const heading = `# ${title.trim() || 'Untitled'}`;
  let from = 0;
  for (const line of doc.iterLines()) {
    if (LEADING_H1.test(line)) return;
    if (EMPTY_H1.test(line)) return { from, to: from + line.length, insert: heading };
    if (line.trim()) break;
    from += line.length + 1;
  }
  return { from: 0, insert: heading + '\n\n' };
}

/**
 * Whether the guard below looks after this document: only while its H1 stands
 * on line 1 (or its bare `# ` while it is being retyped). A page shaped
 * otherwise — a blank line above its heading, or no heading at all — is edited
 * freely; the guard would refuse almost every edit there.
 */
function guardsTitle(tr: Transaction): boolean {
  const first = tr.startState.doc.line(1).text;
  return LEADING_H1.test(first) || EMPTY_H1.test(first);
}

function userChangedDocument(tr: Transaction): boolean {
  return tr.docChanged && (
    tr.isUserEvent('input') ||
    tr.isUserEvent('delete') ||
    tr.isUserEvent('move') ||
    tr.isUserEvent('undo') ||
    tr.isUserEvent('redo')
  );
}

/** A single change that replaces the WHOLE old document (Ctrl+A → Delete / a paste over everything). */
function replacesWholeDocument(tr: Transaction): boolean {
  let whole = false;
  let count = 0;
  tr.changes.iterChanges((fromA, toA) => {
    count += 1;
    if (fromA === 0 && toA === tr.startState.doc.length) whole = true;
  });
  return whole && count === 1;
}

/** All changes lie inside the OLD first line (an edit/erase of the heading itself). */
function confinedToFirstLine(tr: Transaction): boolean {
  const firstTo = tr.startState.doc.line(1).to;
  let confined = true;
  let count = 0;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    count += 1;
    if (toA > firstTo || inserted.toString().includes('\n')) confined = false;
  });
  return confined && count > 0;
}

/**
 * The H1 of a page can be renamed, but cannot be erased or glued to the first
 * paragraph.
 *
 * The exception (06.09.2026, "deleting everything is impossible"): a
 * replacement of the whole document — Ctrl+A → Delete or a paste over a
 * selection of everything — is NOT rejected but repaired: the heading goes
 * back to its place, the rest of the change is applied. Otherwise the user
 * can neither clear the page nor paste new text in place of the old.
 */
export function protectPageTitle(legacyTitle?: () => string | undefined): Extension {
  const reject = EditorState.changeFilter.of((tr) => {
    if (!userChangedDocument(tr) || !guardsTitle(tr)) return true;
    const first = tr.newDoc.line(1).text;
    // "# " without text — the user erased the heading to type a new one; that
    // is allowed (06.09.2026, "it is impossible to overwrite it completely"). A
    // line without `#` at all is either a replacement of the whole document or
    // an edit within the first line only; both cases are repaired by the
    // transactionFilter below.
    if (/^#\s*$/.test(first)) return true;
    if (!LEADING_H1.test(first)) return replacesWholeDocument(tr) || confinedToFirstLine(tr);

    const oldFirst = tr.startState.doc.line(1);
    let erasedBoundary = false;
    tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      if (fromA <= oldFirst.to && toA > oldFirst.to && !inserted.toString().includes('\n')) {
        erasedBoundary = true;
      }
    });
    return !erasedBoundary;
  });

  const repair = EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || tr.annotation(ySyncAnnotation)) return tr;
    const fallback = legacyTitle?.();
    if (fallback && missingTitleChange(tr.startState.doc, fallback)) {
      const changes = missingTitleChange(tr.newDoc, fallback);
      if (changes) return [tr, { changes, sequential: true }];
    }
    if (!userChangedDocument(tr) || !guardsTitle(tr)) return tr;
    const first = tr.newDoc.line(1).text;
    if (LEADING_H1.test(first) || /^#\s*$/.test(first)) return tr;
    if (!replacesWholeDocument(tr)) {
      // The user selected the whole title INCLUDING the hidden `# ` marker and
      // typed over it: keep what they typed, put the marker back.
      if (!confinedToFirstLine(tr)) return tr;
      return [tr, { changes: { from: 0, insert: '# ' }, sequential: true }];
    }
    const oldFirst = tr.startState.doc.line(1).text;
    const title = LEADING_H1.test(oldFirst) ? oldFirst : '# Untitled';
    const prefix = `${title}\n\n`;
    const body = tr.newDoc.toString();
    const caret = body.length === 0 ? prefix.length : prefix.length + body.length;
    return [tr, { changes: { from: 0, insert: prefix }, selection: { anchor: caret }, sequential: true }];
  });

  return [reject, repair];
}

/**
 * Double-click on the H1 selects the TITLE TEXT (after the `# ` marker, before
 * the line break), so typing replaces the title in place. CodeMirror's own
 * word/line selection on this line ended up spanning the line break — the
 * caret landed on the next line and the title could not be retyped
 * (06.09.2026, owner: "the caret is at the bottom anyway").
 */
export function selectTitleOnDoubleClick(): Extension {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.detail < 2 || event.button !== 0) return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos == null) return false;
      const line = view.state.doc.lineAt(pos);
      if (line.number !== 1) return false;
      const marker = /^#\s*/.exec(line.text);
      if (!marker) return false;
      event.preventDefault();
      view.dispatch({ selection: { anchor: line.from + marker[0].length, head: line.to } });
      view.focus();
      return true;
    },
  });
}
