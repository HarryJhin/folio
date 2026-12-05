import { useCallback, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { WidgetType, type EditorView } from '@codemirror/view';
import { Markdown } from '../markdown';
import { revealSource } from './editor-services';
import './markdown-widget.css';

export type MountMarkdown = (host: HTMLElement, source: string | null) => void;

const observers = new WeakMap<HTMLElement, ResizeObserver>();

export class MarkdownWidget extends WidgetType {
  constructor(readonly source: string, readonly inline: boolean, readonly mount: MountMarkdown) {
    super();
  }

  eq(other: MarkdownWidget): boolean {
    return this.source === other.source && this.inline === other.inline && this.mount === other.mount;
  }

  toDOM(view: EditorView): HTMLElement {
    const host = document.createElement('div');
    host.contentEditable = 'false';
    host.className = this.inline ? 'cm-md-inline-widget' : 'cm-md-block-markdown';
    host.addEventListener('mousedown', event => {
      if (event.button !== 0 || (event.target as Element).closest('a, button, input, label, form, select, textarea, summary, [role="dialog"]')) return;
      event.preventDefault();
      revealSource(view, host);
    });
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        if (view.dom.isConnected) view.requestMeasure();
      });
      observer.observe(host);
      observers.set(host, observer);
    }
    this.mount(host, this.source);
    return host;
  }

  destroy(host: HTMLElement): void {
    observers.get(host)?.disconnect();
    this.mount(host, null);
  }
}

export function useMarkdownPortals(space: string, pagePath: string, pageId: string, shareToken?: string) {
  const nextKey = useRef(0);
  const [entries, setEntries] = useState<Array<{ host: HTMLElement; source: string; key: number }>>([]);
  const mountMarkdown = useCallback<MountMarkdown>((host, source) => {
    if (source === null) {
      setEntries(previous => previous.filter(entry => entry.host !== host));
    } else {
      const entry = { host, source, key: nextKey.current++ };
      setEntries(previous => [...previous, entry]);
    }
  }, []);
  const embedded = useMemo(() => ({ depth: 0, chain: [pageId] }), [pageId]);
  const portals = entries.map(({ host, source, key }) => createPortal(
    <Markdown markdown={source} space={space} pagePath={pagePath} pageId={pageId}
      embedded={embedded} shareToken={shareToken} shareLinksPageId={shareToken ? pageId : undefined} />,
    host, String(key),
  ));
  return { mountMarkdown, portals };
}
