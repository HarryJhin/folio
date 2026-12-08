import { syntaxTree } from '@codemirror/language';
import { ofmTokenAt } from './ofm-live';
import { Prec } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { followPageLink, followWikilink } from '../markdown/followPageLink';
import { renderMarkdownToHtml } from '../markdown/pipeline';
import { LruCache, linkAt } from './link-preview';
import { pageContextFacet, type PageContext } from './live-preview';
import { scrollToDocumentFragment } from './scroll-to-heading';
import { showToast } from './toast';

const marks = new WeakMap<PageContext, LruCache<Decoration | null>>();

export function documentLinkDecoration(view: EditorView, from: number, to: number, cls: string) {
  const context = view.state.facet(pageContextFacet);
  if (!context.navigate) return null;
  const link = cls === 'cm-md-link' ? linkAt(view, from) : ofmTokenAt(view.state.doc, syntaxTree(view.state), from);
  if (!link) return null;
  const text = view.state.sliceDoc(link.from, link.to);
  const source = 'definition' in link && link.definition ? `${text}\n\n${link.definition}` : text;
  let cache = marks.get(context);
  if (!cache) {
    cache = new LruCache(128);
    marks.set(context, cache);
  }
  let mark = cache.get(source);
  if (mark === undefined) {
    const template = document.createElement('template');
    template.innerHTML = renderMarkdownToHtml(source, { ...context, origin: window.location.origin, tagsClickable: !context.shareToken });
    const anchor = template.content.querySelector('a[href]');
    if (anchor) {
      const attributes: Record<string, string> = { class: cls + ' cm-folio-document-link', draggable: 'false', tabindex: '0' };
      for (const key of ['href', 'rel', 'target', 'data-folio-nav', 'data-folio-link', 'data-folio-file', 'data-folio-tag', 'data-wikilink-self', 'data-wikilink-state', 'data-wikilink']) {
        const value = anchor.getAttribute(key);
        if (value !== null) attributes[key] = value;
      }
      mark = Decoration.mark({ tagName: 'a', attributes });
    } else {
      mark = null;
    }
    cache.set(source, mark);
  }
  return mark?.range(from, to) ?? null;
}

export function followEditorDocumentLink(anchor: HTMLAnchorElement, view: EditorView): boolean {
  const { space, shareToken, navigate, offerWikilink } = view.state.facet(pageContextFacet);
  if (!navigate) return false;
  if (followWikilink(anchor, hash => scrollToDocumentFragment(view, hash), name => offerWikilink?.(name))) return true;
  if (followPageLink(anchor, { space, shareToken, navigate, showHint: message => showToast(view, message) })) return true;
  return Boolean(anchor.getAttribute('href')?.startsWith('#') && scrollToDocumentFragment(view, anchor.hash));
}

function activate(anchor: HTMLAnchorElement, view: EditorView) {
  if (followEditorDocumentLink(anchor, view)) return true;
  const destination = document.createElement('a');
  destination.href = anchor.href;
  destination.target = anchor.target;
  destination.rel = anchor.rel;
  destination.click();
  return true;
}

export const documentLinkEvents = Prec.highest(EditorView.domEventHandlers({
  click(event, view) {
    const anchor = (event.target as Element | null)?.closest<HTMLAnchorElement>('a.cm-folio-document-link[href]');
    if (!anchor || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey) return false;
    const selection = view.dom.ownerDocument.getSelection();
    if (event.shiftKey || !view.state.selection.main.empty || (selection && !selection.isCollapsed)) return true;
    return activate(anchor, view);
  },
  keydown(event, view) {
    const anchor = event.target;
    if (event.key !== 'Enter' || !(anchor instanceof HTMLAnchorElement) || !anchor.matches('a.cm-folio-document-link[href]')) return false;
    return activate(anchor, view);
  },
}));
