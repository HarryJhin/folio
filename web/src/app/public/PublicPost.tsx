import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { PageDoc } from '@shared/contracts';
import { toUiLanguage } from '../../i18n/languages';
import { keepEndSlot, keepTitleSlot } from '../../markdown/titleSlot';
import { formatCalendarValue } from '../formatDate';
import { PublicSeries, PublicSeriesLinks } from './PublicSeries';
import './publicPost.css';

interface PublicPostProps {
  post?: NonNullable<PageDoc['publicPost']>;
  series?: NonNullable<PageDoc['publicSeries']>;
  pageId?: string;
  pageUrl?: (pageId: string) => string;
  lang: string | null;
  children: ReactNode;
}

interface Section {
  element: HTMLElement;
  text: string;
}

export function PublicPost({ post, series, pageId, pageUrl, lang, children }: PublicPostProps) {
  const language = toUiLanguage(lang);
  const { t, i18n } = useTranslation('app', { lng: language ?? undefined });
  const prose = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLDetailsElement>(null);
  const openedByHover = useRef(false);
  const [slot] = useState(() => document.createElement('div'));
  const [endSlot] = useState(() => document.createElement('div'));
  const [sections, setSections] = useState<Section[]>([]);
  const [active, setActive] = useState('');
  useLayoutEffect(() => {
    if (prose.current) return keepTitleSlot(prose.current, slot);
  }, [slot]);
  useLayoutEffect(() => {
    if (prose.current && series) return keepEndSlot(prose.current, endSlot);
  }, [endSlot, series]);

  useLayoutEffect(() => {
    const root = prose.current?.querySelector('.folio-markdown');
    if (!root || !post?.toc) return;
    const collect = () => {
      const next = Array.from(root.querySelectorAll<HTMLElement>('h2[id], h3[id]'))
        .filter((element) => element.closest('.folio-markdown') === root)
        .map((element) => ({ element, text: element.textContent?.trim() ?? '' }));
      for (const { element } of next) element.tabIndex = -1;
      setSections((current) => current.length === next.length && current.every((s, i) =>
        s.element === next[i].element && s.text === next[i].text) ? current : next);
    };
    collect();
    const observer = new MutationObserver((changes) => {
      if (changes.some((change) => !slot.contains(change.target) && !endSlot.contains(change.target))) collect();
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [post?.toc, slot, endSlot]);

  useLayoutEffect(() => {
    const main = prose.current?.closest('main');
    if (!main || !post?.toc || sections.length < 2) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (main.scrollHeight <= main.clientHeight) {
        setActive((id) => sections.some(({ element }) => element.id === id) ? id : sections[0].element.id);
        return;
      }
      if (main.scrollTop + main.clientHeight >= main.scrollHeight - 1) {
        setActive(sections[sections.length - 1].element.id);
        return;
      }
      const threshold = main.getBoundingClientRect().top + 48;
      let current = sections[0].element;
      for (const { element } of sections) {
        if (element.getClientRects().length === 0) continue;
        if (element.getBoundingClientRect().top > threshold) break;
        current = element;
      }
      setActive(current.id);
    };
    const queue = () => { if (!frame) frame = requestAnimationFrame(update); };
    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(queue, { root: main }) : undefined;
    for (const { element } of sections) observer?.observe(element);
    update();
    main.addEventListener('scroll', queue, { passive: true });
    window.addEventListener('resize', queue);
    return () => {
      observer?.disconnect();
      main.removeEventListener('scroll', queue);
      window.removeEventListener('resize', queue);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [sections, post?.toc]);

  const hasToc = post?.toc && sections.length >= 2;
  return (
    <div ref={prose}>
      {children}
      {createPortal(
        <>
          {post?.date && <div className="folio-post-date">
            {t('publicSite.publishedOn')} <time dateTime={post.date}>{formatCalendarValue(post.date, language ?? i18n.language)}</time>
          </div>}
          {series && pageId && pageUrl && <PublicSeries series={series} pageId={pageId} pageUrl={pageUrl} lang={lang} />}
          {hasToc && (
            <details ref={details} className="folio-post-toc"
              onPointerEnter={(event) => {
                if (event.pointerType === 'mouse' && window.matchMedia('(min-width: 1100px)').matches && !event.currentTarget.open) {
                  openedByHover.current = true;
                  event.currentTarget.open = true;
                }
              }}
              onPointerLeave={(event) => {
                if (openedByHover.current && !event.currentTarget.contains(document.activeElement)) event.currentTarget.open = false;
                openedByHover.current = false;
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && event.currentTarget.open) {
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector('summary')?.focus();
                }
              }}
            >
              <summary aria-label={t('publicSite.contents')}>
                <span className="folio-post-toc-label">{t('publicSite.contents')}</span>
                <span className="folio-post-toc-marks" aria-hidden="true">{sections.map(({ element }) =>
                  <span key={element.id} data-level={element.tagName} data-current={element.id === active} />)}</span>
              </summary>
              <nav aria-label={t('publicSite.contents')}>
                {sections.map(({ element, text }) =>
                  <a key={element.id} data-level={element.tagName} href={`#${encodeURIComponent(element.id)}`}
                    aria-current={element.id === active ? 'location' : undefined}
                    onClick={(event) => {
                      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                      if (details.current) details.current.open = false;
                      setActive(element.id);
                      element.focus({ preventScroll: true });
                    }}>{text}</a>)}
              </nav>
            </details>
          )}
        </>, slot)}
      {series && pageId && pageUrl && createPortal(<PublicSeriesLinks series={series} pageId={pageId} pageUrl={pageUrl} lang={lang} />, endSlot)}
    </div>
  );
}
