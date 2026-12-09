/**
 * "Jump to this heading" for the CodeMirror surface — what the outline panel
 * needs in source/live mode, where there is no rendered `<h1-6 id="...">` DOM to
 * scrollIntoView (see app/outline/OutlinePanel.tsx).
 *
 * Slugs MUST be the very ones the outline panel and the rendering pipeline use,
 * or a click would silently find nothing. So the headings come from the same
 * `parseHeadings` (markdown/headings.ts) that `extractHeadings` is built on —
 * one parse, one slug rule. `headingPositions` adds the document offset each
 * heading starts at, which `extractHeadings` does not return. A test in
 * scroll-to-heading.test.ts asserts the two produce identical slug lists.
 */
import { markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { ofmBlockPosition } from './ofm-live';
import { EditorSelection, type EditorState, type Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { stripFrontmatter } from '../markdown/frontmatter';
import { HEADING_ID_PREFIX, parseHeadings } from '../markdown/headings';
import { slugify } from '../markdown/slugify';

export interface HeadingPosition {
  slug: string;
  /** Offset of the heading's first character in the *original* markdown. */
  pos: number;
}

/** Every heading in document order, with its deduped slug and its offset. */
export function headingPositions(markdown: string): HeadingPosition[] {
  const body = stripFrontmatter(markdown);
  // stripFrontmatter only ever removes a prefix, so the difference in length is
  // exactly how far every offset below has to be shifted back.
  const shift = markdown.length - body.length;
  const out: HeadingPosition[] = [];
  for (const heading of parseHeadings(body)) {
    if (heading.offset === undefined) continue;
    out.push({ slug: heading.slug, pos: shift + heading.offset });
  }
  return out;
}

/** What `#…` names, decoded; empty when it names nothing. */
export function fragmentId(hash: string): string {
  try {
    return decodeURIComponent(hash.replace(/^#/, ''));
  } catch {
    return '';
  }
}

function fragmentPosition(state: EditorState, hash: string): number | undefined {
  let id = fragmentId(hash);
  if (!id) return undefined;
  const doc = state.doc;
  if (id.startsWith(HEADING_ID_PREFIX)) id = id.slice(HEADING_ID_PREFIX.length);
  if (id.startsWith('^')) {
    const parsed = syntaxTree(state);
    const tree = parsed.length === doc.length ? parsed : markdownLanguage.parser.parse(doc.toString());
    return ofmBlockPosition(doc, tree, id.slice(1));
  }
  const slug = slugify(id);
  return slug ? headingPositions(doc.toString()).find(heading => heading.slug === slug)?.pos : undefined;
}

/** Looking a fragment up parses the whole document, so the position found last for each document is kept. */
const lastFragment = new WeakMap<Text, { hash: string; pos: number | undefined }>();

export function scrollToDocumentFragment(view: EditorView, hash: string): boolean {
  let found = lastFragment.get(view.state.doc);
  if (found?.hash !== hash) {
    found = { hash, pos: fragmentPosition(view.state, hash) };
    lastFragment.set(view.state.doc, found);
  }
  const { pos } = found;
  if (pos === undefined) return false;
  view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 24 }) });
  return true;
}

/**
 * Put the caret on the heading with this slug and scroll it to the top of the
 * editor. Returns false when the document has no such heading, so a caller can
 * fall back to whatever it did before (the reading view's own anchor scroll).
 */
export function scrollToHeading(view: EditorView, slug: string): boolean {
  const found = headingPositions(view.state.doc.toString()).find((heading) => heading.slug === slug);
  if (!found || found.pos > view.state.doc.length) return false;

  const line = view.state.doc.lineAt(found.pos);
  view.dispatch({
    selection: EditorSelection.cursor(line.from),
    effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 24 }),
  });
  view.focus();
  return true;
}

/**
 * Put the caret at this raw-markdown offset and scroll it to the top of the
 * editor — the notes panel's counterpart to scrollToHeading, for a
 * markdown/notes.ts NoteEntry, which has no slug of its own to look a
 * heading up by, only the offset (`pos`) it was found at. `false` when the
 * offset doesn't fit the CURRENT document (it was computed from a possibly
 * stale markdown snapshot — see OutlinePanel.tsx's own doc comment on why
 * that can happen), so a caller can fall back the same way scrollToHeading's
 * callers do.
 */
export function scrollToOffset(view: EditorView, pos: number): boolean {
  if (pos < 0 || pos > view.state.doc.length) return false;

  const line = view.state.doc.lineAt(pos);
  view.dispatch({
    selection: EditorSelection.cursor(line.from),
    effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 24 }),
  });
  view.focus();
  return true;
}

/* ------------------------------------------------- the mounted editor view -- */

let mounted: EditorView | null = null;

/**
 * The editor host registers its view here (editor/index.tsx) so code outside the
 * zone — the outline panel lives in app/ and never sees a CodeMirror instance —
 * can reach it without the view being threaded through React props.
 */
export function setMountedEditorView(view: EditorView): void {
  mounted = view;
}

/**
 * Paired with the setter on unmount. Checks identity first: React tears the old
 * host down *after* a replacement has already registered itself in some orders,
 * and an unconditional clear would leave the live editor unreachable.
 */
export function clearMountedEditorView(view: EditorView): void {
  if (mounted === view) mounted = null;
}

/** Null in reading mode and while the collab session is still connecting. */
export function mountedEditorView(): EditorView | null {
  return mounted;
}

/** `scrollToHeading` against whichever editor is on screen; false when none is. */
export function scrollActiveEditorToHeading(slug: string): boolean {
  return mounted ? scrollToHeading(mounted, slug) : false;
}

/** `scrollToOffset` against whichever editor is on screen; false when none is. */
export function scrollActiveEditorToOffset(pos: number): boolean {
  return mounted ? scrollToOffset(mounted, pos) : false;
}
