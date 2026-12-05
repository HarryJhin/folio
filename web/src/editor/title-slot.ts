/**
 * The slot under the page title (the page's properties, Notion-like — owner, 07.11.2026).
 *
 * The title is the document's own first line (`# Title`), so "under the title" is inside the document:
 *
 * - Editing: a block widget right after line 1 when that line is an H1, else at the very top. Its DOM is ONE
 *   host element owned by PageEditor (React portals the properties into it), so CodeMirror dropping and re-creating
 *   the widget — scrolled out of the viewport, the decoration rebuilt — moves the same node and never remounts what
 *   is inside it. The widget ignores its events (the fields inside are not the editor's) and asks for a re-measure
 *   whenever the host changes height (the panel opening), or the lines below would keep stale offsets.
 * - Reading: the rendered markdown is not React's to share, so the host is placed by hand after the first H1 — when
 *   the page opens with one — and put back whenever the renderer replaces that part of the page.
 */
import { StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';

const H1 = /^#[ \t]/;

class PageSlotWidget extends WidgetType {
  constructor(readonly host: HTMLElement) {
    super();
  }

  eq(other: WidgetType): boolean {
    return other instanceof PageSlotWidget && other.host === this.host;
  }

  toDOM(view: EditorView): HTMLElement {
    const host = this.host;
    host.contentEditable = 'false';
    watchHeight(host, view);
    return host;
  }

  ignoreEvent(): boolean {
    return true;
  }

  destroy(): void {
    // The host outlives the widget (PageEditor owns it); nothing to tear down here.
  }
}

/** One observer per host: the view it measures is the latest one that drew it. */
const observed = new WeakMap<HTMLElement, { observer: ResizeObserver; view: EditorView }>();

function watchHeight(host: HTMLElement, view: EditorView) {
  const known = observed.get(host);
  if (known) {
    known.view = view;
    return;
  }
  if (typeof ResizeObserver === 'undefined') return;
  const entry = {
    view,
    observer: new ResizeObserver(() => {
      if (entry.view.dom.isConnected) entry.view.requestMeasure();
    }),
  };
  entry.observer.observe(host);
  observed.set(host, entry);
}

function build(state: EditorState, widget: PageSlotWidget, position: 'under-title' | 'footer'): DecorationSet {
  if (position === 'footer') {
    return Decoration.set([Decoration.widget({ widget, block: true, side: 2 }).range(state.doc.length)]);
  }
  const first = state.doc.line(1);
  const deco = H1.test(first.text)
    ? Decoration.widget({ widget, block: true, side: 1 }).range(first.to)
    : Decoration.widget({ widget, block: true, side: -1 }).range(0);
  return Decoration.set([deco]);
}

export function pageSlot(host: HTMLElement, position: 'under-title' | 'footer'): Extension {
  const widget = new PageSlotWidget(host);
  return StateField.define<DecorationSet>({
    create: (state) => build(state, widget, position),
    // Rebuilt rather than mapped: a mapped block at the end of line 1 would follow text typed at that point (Enter
    // at the end of the title) onto line 2. The widget is the same, so CodeMirror keeps the DOM.
    update: (deco, tr) => (tr.docChanged ? build(tr.state, widget, position) : deco),
    provide: (field) => EditorView.decorations.from(field),
  });
}

export { keepTitleSlot, placeTitleSlot } from '../markdown/titleSlot';
