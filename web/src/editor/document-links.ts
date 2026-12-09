import { language, syntaxTree } from '@codemirror/language';
import type { Tree } from '@lezer/common';
import { ofmTokenAt } from './ofm-live';
import { Prec, Text } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { folioLinkNavPath, parseFolioLink } from '../markdown/folioLinks';
import { followPageLink, followWikilink } from '../markdown/followPageLink';
import { HEADING_ID_PREFIX } from '../markdown/headings';
import { renderMarkdownToHtml } from '../markdown/pipeline';
import { LruCache, linkAt } from './link-preview';
import { revealSource } from './editor-services';
import { computeInlineSpecs } from './live-decorations';
import { pageContextFacet, type PageContext } from './live-preview';
import { fragmentId, scrollToDocumentFragment } from './scroll-to-heading';
import { showToast } from './toast';

const marks = new WeakMap<PageContext, LruCache<Decoration | null>>();

function linkSource(doc: Text, tree: Tree, from: number, cls: string) {
  return cls === 'cm-md-link' ? linkAt(doc, tree, from) : ofmTokenAt(doc, tree, from);
}

/** The anchor Reading draws for each of `sources`, one link each. */
function renderLinks(context: PageContext, sources: readonly string[]): (Element | null)[] {
  const template = document.createElement('template');
  template.innerHTML = renderMarkdownToHtml(sources.join('\n\n'), {
    ...context, origin: window.location.origin, tagsClickable: !context.shareToken,
    // The editor shows the label as written: the server is not asked for the titles of pages.
    folioLinks: { resolve: () => undefined, ensureResolve: () => {} },
  });
  if (sources.length === 1) return [template.content.querySelector('a[href]')];
  const paragraphs = Array.from(template.content.children);
  if (paragraphs.length !== sources.length) return sources.flatMap(source => renderLinks(context, [source]));
  return paragraphs.map(paragraph => paragraph.querySelector('a[href]'));
}

function anchorMark(anchor: Element | null, cls: string): Decoration | null {
  if (!anchor) return null;
  const attributes: Record<string, string> = { class: cls + ' cm-folio-document-link', draggable: 'false', tabindex: '0' };
  for (const key of ['href', 'rel', 'target', 'data-folio-nav', 'data-folio-link', 'data-folio-file', 'data-folio-tag', 'data-wikilink-self', 'data-wikilink-state', 'data-wikilink']) {
    const value = anchor.getAttribute(key);
    if (value !== null) attributes[key] = value;
  }
  return Decoration.mark({ tagName: 'a', attributes });
}

interface FoundLink {
  doc: Text;
  tree: Tree;
  from: number;
  cls: string;
}

function linkMarks(context: PageContext, links: readonly FoundLink[]): (Decoration | null)[] {
  let cache = marks.get(context);
  if (!cache) {
    cache = new LruCache(2000);
    marks.set(context, cache);
  }
  const known = new Map<string, Decoration | null>();
  const plain: { source: string; cls: string }[] = [];
  const sources = links.map(({ doc, tree, from, cls }) => {
    const link = linkSource(doc, tree, from, cls);
    if (!link) return null;
    const text = doc.sliceString(link.from, link.to);
    const definition = 'definition' in link ? link.definition : undefined;
    const source = definition ? `${text}\n\n${definition}` : text;
    if (known.has(source)) return source;
    const mark = cache.get(source);
    if (mark !== undefined) known.set(source, mark);
    else if (definition) known.set(source, anchorMark(renderLinks(context, [source])[0], cls));
    else {
      known.set(source, null);
      plain.push({ source, cls });
    }
    return source;
  });
  // In one call: starting the pipeline takes longer than reading a link.
  if (plain.length) renderLinks(context, plain.map(link => link.source)).forEach((anchor, i) => known.set(plain[i].source, anchorMark(anchor, plain[i].cls)));
  for (const [source, mark] of known) cache.set(source, mark);
  return sources.map(source => source === null ? null : known.get(source) ?? null);
}

export function documentLinkDecoration(view: EditorView, from: number, to: number, cls: string) {
  const context = view.state.facet(pageContextFacet);
  if (!context.navigate) return null;
  const [mark] = linkMarks(context, [{ doc: view.state.doc, tree: syntaxTree(view.state), from, cls }]);
  return mark?.range(from, to) ?? null;
}

/** The links of lines drawn outside the text (table cells), found as the links of the text are. */
function findLineLinks(view: EditorView, lines: readonly string[], references: string) {
  const parser = view.state.facet(language)?.parser;
  if (!parser || !lines.length) return [];
  // A word in front keeps a line from opening a block (`# …`, `<div>`).
  const lead = 'x ';
  // A cell writes `|` as `\|`, also in the name of a reference; its line has it as `|`.
  const doc = Text.of([...lines.flatMap(line => [lead + line, '']), ...references.replaceAll('\\|', '|').split('\n')]);
  const tree = parser.parse(doc.toString());
  return computeInlineSpecs({ doc, tree, selection: [], ranges: [{ from: 0, to: doc.length }], live: false }).flatMap(spec => {
    if (spec.kind !== 'mark' || (spec.cls !== 'cm-md-link' && spec.cls !== 'cm-md-wikilink')) return [];
    const line = doc.lineAt(spec.from);
    const index = (line.number - 1) / 2;
    return index < lines.length ? [{ doc, tree, spec, index, start: line.from + lead.length }] : [];
  });
}

interface LineLink {
  /** The label in the line. */
  from: number;
  to: number;
  attributes: Record<string, string>;
}

const knownLines = new WeakMap<PageContext, { references: string; links: LruCache<LineLink[]> }>();

export function lineLinks(view: EditorView, context: PageContext, lines: readonly string[], references: string): LineLink[][] {
  let known = knownLines.get(context);
  if (known?.references !== references) {
    known = { references, links: new LruCache(5000) };
    knownLines.set(context, known);
  }
  const { links } = known;
  const found = new Map(lines.map(line => [line, links.get(line)]));
  const unread = Array.from(found.keys()).filter(line => !found.get(line));
  for (const line of unread) found.set(line, []);
  const read = findLineLinks(view, unread, references);
  linkMarks(context, read.map(({ doc, tree, spec }) => ({ doc, tree, from: spec.from, cls: spec.cls }))).forEach((mark, i) => {
    const { spec, index, start } = read[i];
    if (mark) found.get(unread[index])!.push({ from: spec.from - start, to: spec.to - start, attributes: { ...mark.spec.attributes, class: spec.cls } });
  });
  for (const line of unread) links.set(line, found.get(line)!);
  return lines.map(line => found.get(line)!);
}

function followEditorDocumentLink(anchor: HTMLAnchorElement, view: EditorView): boolean {
  const { space, shareToken, navigate, offerWikilink } = view.state.facet(pageContextFacet);
  if (!navigate) return false;
  if (followWikilink(anchor, hash => scrollToDocumentFragment(view, hash), name => offerWikilink?.(name))) return true;
  if (followPageLink(anchor, { space, shareToken, navigate, showHint: message => showToast(view, message) })) return true;
  if (anchor.getAttribute('href')?.startsWith('#')) {
    if (scrollToDocumentFragment(view, anchor.hash)) return true;
    // A footnote of a preview: the note is drawn in the block, not in the text.
    const id = HEADING_ID_PREFIX + fragmentId(anchor.hash);
    const target = Array.from(anchor.closest('.folio-markdown')?.querySelectorAll('[id]') ?? []).find(element => element.id === id);
    const cut = target?.closest<HTMLElement>('.cm-md-mdxblock--clipped');
    // Its notes are in the part that is not shown.
    if (cut) revealSource(view, cut);
    else target?.scrollIntoView({ block: 'center' });
    return Boolean(target);
  }
  const page = shareToken ? null : parseFolioLink(anchor.href, window.location.origin);
  if (page) navigate(folioLinkNavPath(page) + anchor.search + anchor.hash);
  return Boolean(page);
}

export function openDocumentLink(anchor: HTMLAnchorElement, view: EditorView) {
  if (followEditorDocumentLink(anchor, view)) return true;
  const destination = document.createElement('a');
  destination.href = anchor.href;
  destination.target = anchor.target;
  destination.rel = anchor.rel;
  destination.click();
  return true;
}

/** Opens the links of a widget on a click or Enter, as the links of the text open. */
export function followWidgetLinks(widget: HTMLElement, view: EditorView): void {
  const follow = (event: MouseEvent | KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if ('key' in event ? event.key !== 'Enter' : event.button !== 0) return;
    const anchor = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
    if (!anchor) return;
    // The press never took the focus from an open cell (of any table) or its link
    // popover, and leaving the page destroys the editor without an update for
    // `tableCellRescue` to write in.
    const leaveOpenCell = () => {
      if (view.contentDOM.querySelector('.cm-md-cellinput')) (widget.ownerDocument.activeElement as HTMLElement | null)?.blur();
    };
    const drawn = anchor.closest('.folio-markdown');
    const nestedIn = drawn?.parentElement?.closest('.folio-markdown');
    if (nestedIn && widget.contains(nestedIn)) {
      // A note drawn inside the block opens its own links: they are relative to that
      // note. The editor would take Enter for a new line.
      if ('key' in event) event.stopPropagation();
      leaveOpenCell();
      return;
    }
    event.preventDefault();
    // `<Markdown>` would follow the link once more.
    if (drawn) event.stopPropagation();
    // Shift extends the cell selection; the press already did that.
    if (event.shiftKey) return;
    leaveOpenCell();
    openDocumentLink(anchor, view);
  };
  widget.addEventListener('click', follow, true);
  widget.addEventListener('keydown', follow, true);
}

export const documentLinkEvents = Prec.highest(EditorView.domEventHandlers({
  click(event, view) {
    const anchor = (event.target as Element | null)?.closest<HTMLAnchorElement>('a.cm-folio-document-link[href]');
    if (!anchor || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey) return false;
    const selection = view.dom.ownerDocument.getSelection();
    if (event.shiftKey || !view.state.selection.main.empty || (selection && !selection.isCollapsed)) return true;
    return openDocumentLink(anchor, view);
  },
  keydown(event, view) {
    const anchor = event.target;
    if (event.key !== 'Enter' || !(anchor instanceof HTMLAnchorElement) || !anchor.matches('a.cm-folio-document-link[href]')) return false;
    return openDocumentLink(anchor, view);
  },
}));
