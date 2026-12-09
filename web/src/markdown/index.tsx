import { followPageLink, followWikilink } from './followPageLink';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { isMdxPagePath } from '@shared/mdxMarkdown';
import { HEADING_ID_PREFIX } from './headings';
import { holdScroll } from './holdScroll';
import { slugify } from './slugify';
import type { RenderOptions } from './pipeline';
import { ReadingDocument } from './readingDocument';
import { ReadingSelection } from './ReadingSelection';
import { ReadingHtmlRegion } from './ReadingHtmlRegion';
import { copyCodeBlock } from './codeBlocks';
import { WikilinkOffer, type CreateWikilinkPage } from './WikilinkOffer';
import {
  cachedPageLinks,
  fetchPageLinks,
  WIKILINKS_PENDING,
  WIKILINKS_UNAVAILABLE,
  wikilinkContextFromLinks,
  type WikilinkContext,
} from './wikilinks';
import { readCollapsedSlugs, writeCollapsedSlugs } from './collapsible';
import { readTableScrollOverrides, writeTableScrollOverrides } from './tableFit';
import { readUnpinnedTables, writeUnpinnedTables } from './tablePin';
import { ensureMentionIndex, mentionName, onMentionsLoaded } from './mentionIndex';
import { onFolioLinkSettled } from './folioLinkIndex';
import { MermaidBlock } from '../diagrams';
import { Backlinks } from './Backlinks';
import { PageTree } from './PageTree';
import { FormEmbed } from './FormEmbed';
// Obsidian Bases: a ```base block runs as a live view; loaded on demand (and no static markdown -> app edge).
const BaseEmbed = lazy(() => import('../bases/BaseEmbed'));
import type { MarkdownPublicSite } from './publicSite';
import './i18n/register';
import './markdown.css';
import './status.css';
import { attachGlossaryTooltips } from './glossaryTooltip';

// Round 13: re-exported here so EDITOR's live block-widget can
// `import { PageTree } from '../../markdown'`, the same path/pattern
// `Markdown` itself is already imported by (see this file's own PageTree
// import above for the underlying component/props).
export { PageTree } from './PageTree';
export type { PageTreeProps } from './PageTree';
export type { MarkdownPublicSite } from './publicSite';

export interface MarkdownProps {
  markdown: string;
  live?: boolean;
  space: string;
  /** Path of the page being rendered, relative to the space root. */
  pagePath: string;
  /**
   * Real page id, when there is one (absent for e.g. a history-version
   * preview or a synthetic folder listing). Gates the backlinks section
   * (Backlinks.tsx) and *persistence* of collapsed-section state and the
   * table fit/scroll toggle (both still work without one, they just won't
   * survive a reload — there's nothing sensible to key localStorage by).
   */
  pageId?: string;
  /**
   * Round 8: set by the public /share/:token route only. Threaded into the
   * rehype pipeline so image/file URLs keep working for a session-less
   * guest (see relativeLinks.ts), and doubles as "we're rendering for an
   * anonymous share guest" — /api/resolve needs a real session and would
   * just 401, so a relative-page-link click shows a hint instead of ever
   * calling it.
   */
  shareToken?: string;
  /** With `shareToken`: the shared page's id for resolving page and file links within the share. Not a `pageId`: no backlinks or page tree for a guest. */
  shareLinksPageId?: string;
  /**
   * Set by the public site (a published space read by anonymous visitors, app/public/).
   * Like `shareToken` it means "no session here": no mentionable fetch, no backlinks,
   * no page tree, no form embed (a neutral note instead), no title resolution of pasted
   * Folio URLs. Unlike a share link it can navigate: relative `.md` links resolve
   * through the public resolve route and links to the site's own pages become the
   * site's URLs — see publicSite.ts for the shape.
   */
  publicSite?: MarkdownPublicSite;
  /**
   * The reader may create pages (editor+ on this space): a click on a wikilink
   * to a page that does not exist then offers "Create page “Note”" - which
   * needs `onCreatePage`, the app's own create call (it also refreshes the
   * sidebar; markdown/ does not import app/). Without both, the click only says
   * the page does not exist.
   */
  canCreate?: boolean;
  onCreatePage?: CreateWikilinkPage;
  /**
   * Set by EmbedView when this is a note drawn inside another page
   * (`![[Note]]`): `depth` is the nesting level, `chain` the ids of the pages it
   * is nested in. An embedded note is read-only, keeps no per-page state
   * (collapsed sections, table fit), shows no backlinks and leaves the host's
   * heading and note numbering alone.
   */
  embedded?: { depth: number; chain: readonly string[] };
  /** Copy buttons on code blocks; on unless set to false. Turn them off where a click on a code block does something else, so a button could never be pressed. */
  codeCopy?: boolean;
}

/** How many times a wikilink the index had no row for yet is asked about again (the page was edited a moment ago and indexing lags the save). */
const WIKILINK_RETRIES = 2;
const WIKILINK_RETRY_MS = 1500;

/**
 * The page's wikilinks, resolved through its metadata (wikilinks.ts). One
 * request per page containing link syntax, using the caller's access scope.
 */
function useWikilinkContext(pageId: string | undefined, publicSpace: string | undefined, shareToken: string | undefined, enabled: boolean, retry: number, blog = false): WikilinkContext {
  const active = enabled && Boolean(pageId);
  const key = JSON.stringify([pageId, publicSpace, shareToken]);
  const [answer, setAnswer] = useState<{ key: string; context: WikilinkContext }>();
  useEffect(() => {
    if (!active || !pageId) return;
    let cancelled = false;
    fetchPageLinks(pageId, publicSpace, shareToken).then(
      (links) => {
        if (!cancelled) setAnswer({ key, context: wikilinkContextFromLinks(links, Boolean(shareToken)) });
      },
      () => {
        if (!cancelled) setAnswer({ key, context: WIKILINKS_UNAVAILABLE });
      },
    );
    return () => { cancelled = true; };
  }, [active, key, pageId, publicSpace, shareToken, retry]);
  return useMemo(() => {
    if (!active || !pageId) return WIKILINKS_UNAVAILABLE;
    if (answer?.key === key) return answer.context;
    const cached = !blog && !shareToken && cachedPageLinks(pageId, publicSpace, shareToken);
    return cached ? wikilinkContextFromLinks(cached, Boolean(shareToken)) : WIKILINKS_PENDING;
  }, [active, pageId, key, answer, publicSpace, shareToken, blog]);
}

/** The element a `#fragment` of this page points at: a heading by its slug or its text, a block by its id (`^id`, any case). */
function findAnchor(root: HTMLElement, hash: string): HTMLElement | null {
  let fragment = hash.startsWith('#') ? hash.slice(1) : hash;
  try {
    fragment = decodeURIComponent(fragment);
  } catch {
    /* keep as written */
  }
  if (!fragment) return null;
  const doc = root.ownerDocument;
  if (!fragment.startsWith('^')) {
    if (fragment.startsWith(HEADING_ID_PREFIX)) {
      const renderedHeading = doc.getElementById(fragment);
      if (renderedHeading && root.contains(renderedHeading)) return renderedHeading;
    }
    const slug = slugify(fragment);
    return doc.getElementById(HEADING_ID_PREFIX + fragment) ?? (slug ? doc.getElementById(HEADING_ID_PREFIX + slug) : null);
  }
  const wanted = (HEADING_ID_PREFIX + fragment).toLowerCase();
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[id^="user-content-^"]'))) {
    if (el.id.toLowerCase() === wanted) return el;
  }
  return null;
}

export function Markdown({ markdown, live = false, space, pagePath, pageId, shareLinksPageId, shareToken, publicSite, canCreate, onCreatePage, embedded, codeCopy = true }: MarkdownProps) {
  const navigate = useNavigate();
  const location = useLocation();
  // What belongs to the page being SHOWN: its saved collapse/table state and its backlinks. A note drawn inside another page has neither.
  const isEmbedded = embedded !== undefined;
  const ownPageId = isEmbedded ? undefined : pageId;
  const { t, i18n } = useTranslation('markdown');
  const containerRef = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; zoom: number } | null>(null);
  const hintTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [collapsedSlugs, setCollapsedSlugs] = useState<Set<string>>(() => (ownPageId ? readCollapsedSlugs(ownPageId) : new Set()));
  // Per-table override: indices (tables.ts's TableIndexCursor) for which the
  // reader explicitly chose scroll/natural width over the default fit — see
  // tableFit.ts's own doc comment for the two-pass measure/apply split this
  // feeds into below.
  const [tableScrollOverrides, setTableScrollOverrides] = useState<Set<number>>(() =>
    ownPageId ? readTableScrollOverrides(ownPageId) : new Set(),
  );
  // Tall tables the reader unpinned (page scroll instead of inner scroll).
  const [unpinnedTables, setUnpinnedTables] = useState<Set<number>>(() =>
    ownPageId ? readUnpinnedTables(ownPageId) : new Set(),
  );
  // Round 15: bumped once this space's @mentionable list lands, purely to
  // invalidate the `rendered` memo below — mentionName() itself always reads
  // straight from mentionIndex.ts's module cache, this is not the data.
  const [mentionsVersion, setMentionsVersion] = useState(0);
  // Round 22.09.2026: same idea, for a pasted Folio page URL's title/icon
  // (folioLinkIndex.ts) — the rehype plugin that renders it can only ever
  // kick off the resolve, not await it (it runs inside this component's own
  // synchronous `rendered` memo below), so this is what makes the SECOND
  // pass — the one that actually shows the resolved title — happen at all.
  const [linksVersion, setLinksVersion] = useState(0);
  // Obsidian wikilinks: resolved through the page's metadata (wikilinks.ts); `wikilinkRetry` re-asks once or twice for a link the index had no row for yet.
  const [wikilinkRetry, setWikilinkRetry] = useState(0);
  // Wiki links, inline Markdown links and reference definitions may all use the page's index.
  const hasLinks = markdown.includes('[[') || markdown.includes('![') || /\][(\[:]/.test(markdown)
    || Boolean(shareToken && (markdown.includes('/s/') || /<a\s/i.test(markdown)));
  const wikilinks = useWikilinkContext(shareToken ? shareLinksPageId : pageId, publicSite?.space, shareToken, hasLinks, wikilinkRetry, publicSite?.blog);
  // A click on a link to a page that does not exist: what it would create.
  const [missingName, setMissingName] = useState<string | null>(null);

  useEffect(() => () => clearTimeout(hintTimer.current), []);

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLightbox(null);
      if (event.key === '+' || event.key === '=') {
        setLightbox((current) => current && { ...current, zoom: Math.min(4, current.zoom + 0.25) });
      }
      if (event.key === '-') {
        setLightbox((current) => current && { ...current, zoom: Math.max(0.5, current.zoom - 0.25) });
      }
      if (event.key === '0') setLightbox((current) => current && { ...current, zoom: 1 });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightbox]);

  // Round 15: fetch (or reuse the already-cached) mentionable list for this
  // space so @handles can be highlighted below. Skipped for an anonymous
  // share guest — GET /api/spaces/:space/mentionable needs a real session
  // (viewer+) and would just 401, same reasoning as the resolve() skip in
  // handleClick further down: shareToken's presence IS "no session here".
  useEffect(() => {
    if (shareToken || publicSite) return;
    void ensureMentionIndex(space);
    return onMentionsLoaded((loadedSpace) => {
      if (loadedSpace === space) setMentionsVersion((v) => v + 1);
    });
  }, [space, shareToken, publicSite]);

  // Round 22.09.2026: any Folio-page-URL resolution this render's rehype
  // pass kicked off (folioLinkIndex.ts) can land for ANY space/page, not
  // just this one — so, unlike mentions above, this simply bumps on every
  // settle rather than filtering by space; the memo below is cheap to
  // re-run and the alternative (threading which refs THIS render is
  // waiting on back out of a rehype plugin) is not worth it for a handful
  // of links per page.
  useEffect(() => onFolioLinkSettled(() => setLinksVersion((v) => v + 1)), []);

  // Collapse state is scoped to a page id — re-read (rather than carry
  // over) whenever it changes, same reasoning as useLocalStorage's own
  // re-read-on-key-change in app/hooks.ts.
  useEffect(() => {
    setCollapsedSlugs(ownPageId ? readCollapsedSlugs(ownPageId) : new Set());
  }, [ownPageId]);

  // Same re-read-on-key-change reasoning as collapsedSlugs above.
  useEffect(() => {
    setTableScrollOverrides(ownPageId ? readTableScrollOverrides(ownPageId) : new Set());
  }, [ownPageId]);

  useEffect(() => {
    setUnpinnedTables(ownPageId ? readUnpinnedTables(ownPageId) : new Set());
  }, [ownPageId]);

  const renderer = useMemo(() => new ReadingDocument(live, isEmbedded ? pageId : undefined), [live, isEmbedded, space, pageId, pagePath]);
  const shareAsGuest = Boolean(shareToken && new URLSearchParams(location.search).get('as') === 'guest');
  const renderOptions = useMemo<RenderOptions>(() => ({
    space, pagePath, shareToken, shareAsGuest, pageId: shareLinksPageId ?? pageId,
    mentionLookup: handle => mentionName(space, handle),
    origin: typeof window !== 'undefined' ? window.location.origin : undefined,
    publicSite, wikilinks, pageUrl: publicSite?.pageUrl, embedsEnabled: !shareToken,
    tagsClickable: !shareToken && !publicSite, embedded: isEmbedded,
  }), [
    space, pagePath, shareToken, shareAsGuest, shareLinksPageId, pageId, publicSite, wikilinks,
    isEmbedded, mentionsVersion, linksVersion, i18n.language,
  ]);
  const rendered = useMemo(() => renderer.render(markdown, isMdxPagePath(pagePath), renderOptions), [renderer, markdown, pagePath, renderOptions]);

  useEffect(() => {
    if (containerRef.current) return attachGlossaryTooltips(containerRef.current);
  }, [rendered]);

  // A wikilink the index has no row for yet (the page was edited a moment ago): ask again, a couple of times.
  useEffect(() => {
    if (wikilinks.status !== 'ready' || wikilinkRetry >= WIKILINK_RETRIES) return;
    const root = containerRef.current;
    if (!root || !root.querySelector('.folio-wikilink--static:not([data-wikilink=""]), .folio-embed--static[data-wikilink]')) return;
    const timer = setTimeout(() => setWikilinkRetry((n) => n + 1), WIKILINK_RETRY_MS);
    return () => clearTimeout(timer);
  }, [rendered, wikilinks, wikilinkRetry]);

  // `/s/<space>/p/<id>#heading` (a `[[Note#Heading]]` from another page, a copied link): scroll to the heading or block once it is drawn.
  const scrolledFor = useRef('');
  const releaseScroll = useRef<() => void>(undefined);
  useEffect(() => () => releaseScroll.current?.(), [location.hash, pageId, shareLinksPageId]);
  useEffect(() => {
    const root = containerRef.current;
    if (isEmbedded || !root || !location.hash) return;
    const key = JSON.stringify([pageId ?? shareLinksPageId, location.hash]);
    if (scrolledFor.current === key) return;
    const scroll = () => {
      const target = findAnchor(root, location.hash);
      if (!target || !root.contains(target)) return false;
      target.scrollIntoView?.({ block: 'start' });
      return true;
    };
    if (!scroll()) return;
    scrolledFor.current = key;
    releaseScroll.current = holdScroll(root, scroll);
  }, [rendered, location.hash, pageId, shareLinksPageId, isEmbedded]);

  function showHint(message: string) {
    clearTimeout(hintTimer.current);
    setHint(message);
    hintTimer.current = setTimeout(() => setHint(null), 2600);
  }

  function toggleCollapse(slug: string) {
    setCollapsedSlugs((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      if (ownPageId) writeCollapsedSlugs(ownPageId, next);
      return next;
    });
  }

  function toggleTableFit(index: number) {
    setTableScrollOverrides((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      if (ownPageId) writeTableScrollOverrides(ownPageId, next);
      return next;
    });
  }

  function toggleTablePin(index: number) {
    setUnpinnedTables((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      if (ownPageId) writeUnpinnedTables(ownPageId, next);
      return next;
    });
  }

  function handleClick(event: MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    // A click inside a note embedded further down belongs to that <Markdown> (React bubbles it to us through the portal too).
    if (target.closest('.folio-markdown') !== event.currentTarget) return;

    const toggle = target.closest<HTMLButtonElement>('[data-collapse-toggle]');
    if (toggle) {
      event.preventDefault();
      toggleCollapse(toggle.dataset.collapseToggle ?? '');
      return;
    }

    const codeCopyButton = target.closest<HTMLButtonElement>('[data-code-copy]');
    if (codeCopyButton) {
      event.preventDefault();
      void copyCodeBlock(codeCopyButton);
      return;
    }

    const tablePin = target.closest<HTMLButtonElement>('[data-table-pin]');
    if (tablePin) {
      event.preventDefault();
      toggleTablePin(Number(tablePin.dataset.tablePin));
      return;
    }

    const tableToggle = target.closest<HTMLButtonElement>('[data-table-toggle]');
    if (tableToggle) {
      event.preventDefault();
      toggleTableFit(Number(tableToggle.dataset.tableToggle));
      return;
    }

    const image = target.closest<HTMLImageElement>('.folio-md-segment img');
    if (image) {
      event.preventDefault();
      setLightbox({ src: image.currentSrc || image.src, alt: image.alt, zoom: 1 });
      return;
    }

    const anchor = target.closest<HTMLAnchorElement>('a');
    if ((anchor?.dataset.folioNav || anchor?.dataset.wikilinkSelf) && (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return;
    if (followWikilink(target, hash => {
      if (containerRef.current) findAnchor(containerRef.current, hash)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }, setMissingName)) {
      event.preventDefault();
      return;
    }
    if (anchor && followPageLink(anchor, { space, shareToken, publicSite, navigate, showHint })) {
      event.preventDefault();
    }
  }

  return (
    <div className="folio-markdown" ref={containerRef} onClick={handleClick}>
      <ReadingSelection enabled={live} root={containerRef} key={pageId ?? pagePath}>
        {rendered.map(segment =>
          segment.type === 'mermaid' ? (
            <div className="folio-mermaid-segment" key={segment.key}>
              <MermaidBlock code={segment.code} />
            </div>
          ) : segment.type === 'base' ? (
            <div className="folio-base-segment" key={segment.key}>
              {/* A share guest gets a note. A public visitor gets the view over the public pages, run through the page's own block. */}
              {shareToken || (publicSite && !pageId) ? (
                <p className="text-sm text-neutral-400 dark:text-neutral-500">{t('base.unavailable')}</p>
              ) : (
                <Suspense fallback={null}>
                  <BaseEmbed source={segment.code} space={space} pageId={pageId} {...(publicSite ? { run: 'publicBlock' as const, pageHref: publicSite.pageUrl, blog: publicSite.blog } : {})} />
                </Suspense>
              )}
            </div>
          ) : segment.type === 'pagetree' ? (
            <div className="folio-pagetree-segment" key={segment.key}>
              {/* No pageId: same contexts that hide backlinks (a history-version
                  preview, a synthetic folder listing, or the public share route
                  — see this prop's own doc comment) have no "whose subtree"
                  to fetch either. Shows the same empty-state copy rather than
                  attempting a fetch against a blank id. */}
              {pageId && !publicSite ? <PageTree pageId={pageId} depth={segment.depth} /> : (
                <p className="text-sm text-neutral-400 dark:text-neutral-500">{t('pagetree.empty')}</p>
              )}
            </div>
          ) : segment.type === 'form-embed' ? (
            <div className="folio-form-embed-segment" key={segment.key}>
              {/* A form is filled in inside Folio; an anonymous reader of a public site gets a neutral note. */}
              {publicSite || shareToken ? (
                <p className="text-sm text-neutral-400 dark:text-neutral-500">{t('form.publicUnavailable')}</p>
              ) : (
                <FormEmbed pageId={segment.pageId} />
              )}
            </div>
          ) : segment.innerHtmlProp.__html.trim() === '' ? null : (
            <ReadingHtmlRegion live={live} key={segment.key} innerHtmlProp={segment.innerHtmlProp} codeCopy={codeCopy}
              collapsedSlugs={collapsedSlugs} tableScrollOverrides={tableScrollOverrides} unpinnedTables={unpinnedTables}
              pageId={pageId} embedded={embedded} publicSite={publicSite} />
          ),
        )}
      </ReadingSelection>
      {ownPageId && !publicSite && !shareToken && <Backlinks pageId={ownPageId} />}
      {missingName !== null && (
        <WikilinkOffer name={missingName} pagePath={pagePath} createPage={canCreate ? onCreatePage : undefined}
          close={() => setMissingName(null)} showHint={showHint} />
      )}
      {hint && (
        <div className="folio-hint" role="status">
          {hint}
        </div>
      )}
      {lightbox && (
        <div
          className="folio-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={t('image.viewer')}
          onClick={(event) => {
            if (event.target === event.currentTarget) setLightbox(null);
          }}
        >
          <div className="folio-lightbox__toolbar">
            <button
              type="button"
              aria-label={t('image.zoomOut')}
              title={t('image.zoomOut')}
              onClick={() => setLightbox((current) => current && { ...current, zoom: Math.max(0.5, current.zoom - 0.25) })}
            >−</button>
            <button
              type="button"
              className="folio-lightbox__zoom"
              aria-label={t('image.resetZoom')}
              title={t('image.resetZoom')}
              onClick={() => setLightbox((current) => current && { ...current, zoom: 1 })}
            >{Math.round(lightbox.zoom * 100)}%</button>
            <button
              type="button"
              aria-label={t('image.zoomIn')}
              title={t('image.zoomIn')}
              onClick={() => setLightbox((current) => current && { ...current, zoom: Math.min(4, current.zoom + 0.25) })}
            >+</button>
            <button
              type="button"
              className="folio-lightbox__close"
              aria-label={t('image.close')}
              title={t('image.close')}
              onClick={() => setLightbox(null)}
            >×</button>
          </div>
          <div className="folio-lightbox__viewport">
            <img
              src={lightbox.src}
              alt={lightbox.alt}
              draggable="false"
              style={{ width: `calc((100vw - 64px) * ${lightbox.zoom})` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
