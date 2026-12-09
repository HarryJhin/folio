/**
 * Rendered view of a raw HTML block (imported Confluence tables, `<details>`,
 * …). The markup goes through the same `Markdown` component the reading view
 * uses, so rehype-raw + sanitize decide what survives — the editor never
 * renders untrusted HTML on its own terms.
 *
 * Read-only by design: the widget shows the result, its links open, and editing
 * happens in the markdown source, which a click or a caret entering the range
 * reveals.
 */
import { EditorView, WidgetType } from '@codemirror/view';
import { followWidgetLinks } from './document-links';
import { revealSource } from './editor-services';
import { t } from './i18n';
import type { MountMarkdown } from './markdown-widget';

/** The `<summary>` an event landed in, if any. */
function summaryAt(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest('summary') : null;
}

export class HtmlBlockWidget extends WidgetType {
  constructor(
    readonly html: string,
    readonly lang: string,
    readonly mount?: MountMarkdown,
  ) {
    super();
  }

  eq(other: HtmlBlockWidget): boolean {
    return (
      other.html === this.html &&
      other.lang === this.lang &&
      other.mount === this.mount
    );
  }

  get estimatedHeight(): number {
    return 140;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-md-block cm-md-htmlblock';
    wrap.contentEditable = 'false';
    wrap.title = t('html.title');

    const host = document.createElement('div');
    host.className = 'cm-md-htmlblock__host';
    wrap.appendChild(host);
    this.mount?.(host, this.html, { codeCopy: false });
    followWidgetLinks(wrap, view);

    const badge = document.createElement('span');
    badge.className = 'cm-md-htmlblock__badge';
    badge.textContent = 'HTML';
    wrap.appendChild(badge);

    // A `<details>` summary and the links are the interactive parts of an
    // otherwise read-only preview: clicking one must not jump into the markdown
    // source. Everything else in the widget still reveals the source.
    wrap.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      // `preventDefault` either way: a caret landing inside the widget would
      // make the decoration give way to the markdown source, which is exactly
      // what a click on the summary must not do.
      event.preventDefault();
      if ((event.target as Element).closest('summary, a[href]')) return;
      revealSource(view, wrap);
    });

    wrap.addEventListener('click', (event) => {
      const summary = summaryAt(event.target);
      if (!summary) return;
      const details = summary.closest('details');
      if (!details) return;
      // Toggling by hand rather than letting the disclosure do it: the widget
      // sits inside a `contenteditable` surface, where the browser's own
      // activation behaviour is not something to rely on. `preventDefault`
      // keeps a native toggle from undoing this one.
      event.preventDefault();
      details.open = !details.open;
    });

    return wrap;
  }

  destroy(dom: HTMLElement): void {
    const host = dom.querySelector<HTMLElement>('.cm-md-htmlblock__host');
    if (host) this.mount?.(host, null);
  }
}
