import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { yUndoManagerKeymap } from 'y-codemirror.next';
import { trackEdit } from '../analytics';
import { api } from '../app/api';
import { PanelVisibilityToggle } from '../app/outline/panelVisibility';
import { usePageComments } from '../app/comments/usePageCommentsUi';
import { useConnectivity } from '../app/offline/connectivity';
import { usePagePresence, usePublishPagePresence } from '../app/presence';
import { Markdown } from '../markdown';
import { Backlinks } from '../markdown/Backlinks';
import { WikilinkOffer } from '../markdown/WikilinkOffer';
import { showToast } from './toast';
import { useMarkdownPortals } from './markdown-widget';
import { holdScroll } from '../markdown/holdScroll';
import { cachedPageLinks, fetchPageLinks, WIKILINKS_PENDING, WIKILINKS_UNAVAILABLE, wikilinkContextFromLinks, type WikilinkContext } from '../markdown/wikilinks';
import {
  useCollabSession,
  useConnectionStatus,
  useDocumentText,
  usePeerCount,
  useSynced,
  type CollabSession,
  type ConnectionStatus,
} from './collab';
import { folioCollab } from './collab-sync';
import { commentHighlights } from './comment-highlights';
import { useCommentsInView, type EditorComments } from './comment-host';
import { useEmojiFavorites } from '../emoji';
import { editorServicesFacet, type EditorServices } from './editor-services';
import { emojiFavouritesFacet } from './emoji-complete';
import { NS } from './i18n';
import { i18nReload } from './i18n-reload';
import { livePreview, livePreviewConfig } from './live-preview';
import { markdownEditorExtensions } from './markdown-setup';
import { mentions } from './mentions';
import { todoHighlight } from './todo-highlight';
import { MermaidModal, useMermaidModal } from './mermaid-modal';
import { linkPreview } from './link-preview';
import {
  subscribeToolbarPinned,
  toggleToolbarPinned,
  toolbarHotkeyLabel,
  toolbarPinnedNow,
} from './pin-toolbar';
import { copyMarkdown } from './copy-markdown';
import { markdownPasteChooser } from './paste-chooser';
import { childPageDir } from './paths';
import { clearMountedEditorView, scrollToDocumentFragment, setMountedEditorView } from './scroll-to-heading';
import { assetUploads } from './uploads';
import { attachRemotePresenceExpiry } from './remote-presence';
import { protectPageTitle, selectTitleOnDoubleClick } from './protected-title';
import { keepTitleSlot, pageSlot } from './title-slot';
import './editor.css';
import '../markdown/status.css';
import { clearLiveDocText, publishLiveDocText } from '../app/liveDocText';
import { debounce } from './debounce';

/**
 * Round 19: the outline panel (app/outline/OutlinePanel.tsx) scrolls the editor
 * in source/live mode through these. `scrollToHeading(view, slug)` is the plain
 * form; `scrollActiveEditorToHeading(slug)` finds the mounted view itself, which
 * is what a component outside this zone actually has to work with.
 *
 * `scrollToOffset`/`scrollActiveEditorToOffset` are the same pair keyed by a
 * raw markdown offset instead of a heading slug — what the outline panel's
 * "Notes" section (markdown/notes.ts's NoteEntry.pos) needs, since a note
 * entry has no slug of its own.
 */
export {
  scrollToHeading,
  scrollActiveEditorToHeading,
  scrollToOffset,
  scrollActiveEditorToOffset,
  mountedEditorView,
} from './scroll-to-heading';

export interface PageEditorProps {
  pageId: string;
  space: string;
  /** Page path relative to the space root, e.g. "architecture/data-flow.md". */
  pagePath: string;
  /** Display title used to repair a legacy page whose structural H1 was erased. */
  title?: string;
  /**
   * The page lives in a light-footprint space (a repository's docs folder,
   * PageDoc.lightFootprint): its file belongs to the repository, so the editor
   * never inserts an H1 on open and never guards one — `# <file name>` used to
   * land in every page whose title is front matter `title:` (Hugo, Jest, Obsidian).
   */
  lightFootprint?: boolean;
  /** Absolute ws URL base for collab, e.g. ws://localhost:4871/collab */
  collabUrl: string;
  /** Extra query parameters for the collab socket (share links: { share: token }). */
  collabParams?: Record<string, string>;
  /**
   * Share-link token when the reader/editor is an anonymous guest (round 8).
   *
   * collabParams already carried it for the WEBSOCKET, but everything else
   * this component renders needs it too: reading mode hands it to <Markdown>
   * (which appends ?share= to /files URLs and skips the session-only
   * mentionable fetch), and live mode passes it into the live-preview context
   * so inline images resolve through the same guest-visible route. Without it
   * an edit share link showed a broken image in reading and an empty one in
   * live, plus a 401 in the console.
   */
  shareToken?: string;
  readOnly: boolean;
  /**
   * Offer inline comments (app/comments): the button in the chrome row, the side
   * panel, the highlights. Off by default — only a doc page of the app turns it
   * on; a share link or a compare column does not.
   */
  comments?: boolean;
  chromeStart?: ReactNode;
  underTitle?: ReactNode | ((context: UnderTitleContext) => ReactNode);
}

export interface UnderTitleContext {
  reviewedMarkdown: () => string | undefined;
}

/** A moment, so that the outline is not rebuilt on every letter but does not lag noticeably either. */
const OUTLINE_SYNC_DEBOUNCE_MS = 400;

/**
 * The page editor: a CodeMirror 6 view over a Yjs `Y.Text` named "content".
 *
 * All persistence happens through the collab connection — this component never
 * PUTs the markdown to the REST API.
 */
export function PageEditor({
  pageId,
  space,
  pagePath,
  title,
  collabUrl,
  collabParams,
  shareToken,
  readOnly,
  comments: commentsOffered = false,
  chromeStart,
  underTitle,
  lightFootprint = false,
}: PageEditorProps) {
  const { t } = useTranslation(NS);
  const rootRef = useRef<HTMLDivElement>(null);

  // `space` is only what an edit made while the socket is down is filed under
  // in the unsynced-pages list (offline mode) — it never rebuilds the session.
  const session = useCollabSession(pageId, collabUrl, collabParams, space);
  const previousReadOnly = useRef(readOnly);
  useEffect(() => {
    const gainedEditAccess = previousReadOnly.current && !readOnly;
    previousReadOnly.current = readOnly;
    const provider = session?.provider;
    if (gainedEditAccess && provider && (provider.wsconnected || provider.wsconnecting)) {
      provider.disconnect();
      provider.connect();
    }
  }, [session, readOnly]);
  const status = useConnectionStatus(session);
  const synced = useSynced(session);
  const peers = usePeerCount(session);
  // A server page with nothing of it on this device, and no connection to
  // fetch it over: there is no document to show (offline mode, 29.09.2026).
  // A page created offline, or one with a local copy, has text and is not
  // this case; neither is a page that simply has not synced YET while online.
  const connectivity = useConnectivity();
  const unavailableOffline = connectivity === 'offline' && !synced && (!session || session.ytext.length === 0);
  // Round (page presence): reading mode still opens a collab session (see
  // useCollabSession above), so a reader is counted here too, not just an
  // editor — published up to Header via Shell's channel (app/presence.ts).
  const presencePeople = usePagePresence(session?.provider.awareness ?? null, session?.user ?? null);
  usePublishPagePresence(presencePeople);

  // Panels that SUMMARISE the page (the outline and its Notes list) read the
  // live document through app/liveDocText.ts instead of the server's last
  // snapshot — otherwise a heading typed in Live edit doesn't show up there
  // until a refetch (owner, 11.09). Published from an effect on a debounce,
  // never through this component's own state: a re-render per keystroke would
  // drag the whole CodeMirror host with it, and there is nothing here that
  // needs to re-render at all.
  useEffect(() => {
    if (!session) return;
    const push = debounce(() => publishLiveDocText(pageId, session.ytext.toString()), OUTLINE_SYNC_DEBOUNCE_MS);
    push();
    session.ytext.observe(push);
    return () => {
      session.ytext.unobserve(push);
      push.cancel();
      clearLiveDocText(pageId);
    };
  }, [session, pageId]);
  // Optional analytics: that this page was edited (once per page), never what was typed.
  useEffect(() => {
    if (!session || readOnly) return;
    const onEdit = (_event: unknown, tr: { local: boolean; origin: unknown }) => {
      if (tr.local && tr.origin !== 'folio-title-repair') trackEdit('doc', pageId, space);
    };
    session.ytext.observe(onEdit);
    return () => session.ytext.unobserve(onEdit);
  }, [session, pageId, space, readOnly]);
  const markdown = useDocumentText(session, readOnly);
  const comments = usePageComments({
    enabled: commentsOffered && !shareToken,
    pageId,
    session,
    synced,
    reading: readOnly,
    markdown,
    rootRef,
  });
  const mermaid = useMermaidModal();
  const queryClient = useQueryClient();
  // A stable memo, so the view is never rebuilt for this. `createChildPage`
  // backs paste-chooser.ts's "insert as a link" branch — it never touches
  // app/api.ts, only the existing createPage/updatePage it already exports.
  const services = useMemo<EditorServices>(
    () => ({
      ...mermaid.services,
      createChildPage: async ({ markdown: childMarkdown, title }) => {
        try {
          const meta = await api.createPage({ space, parentPath: childPageDir(pagePath), title, kind: 'doc' });
          await api.updatePage(meta.id, { markdown: childMarkdown });
          queryClient.invalidateQueries({ queryKey: ['tree', space] });
          return { id: meta.id, path: meta.path, title: meta.title };
        } catch {
          return null;
        }
      },
    }),
    [mermaid.services, space, pagePath, queryClient],
  );
  // The shared favourites hook is React-bound; the editor's plain-DOM emoji
  // surfaces read them from a facet instead.
  // A share-link guest has no session, so GET /api/me/stars just 401s (twice,
  // via react-query's retry). Emoji favourites are per-user by definition —
  // there is nothing for an anonymous editor to load.
  const { favorites } = useEmojiFavorites(undefined, { enabled: !shareToken });

  // Two hosts for what goes under the title: one the reading page places after its H1, one CodeMirror draws as a
  // block (title-slot.ts). Kept apart so a CodeMirror view being torn down never pulls the reading one out of the page.
  const readingSlot = useMemo(() => makeTitleSlotHost(), []);
  const editingSlot = useMemo(() => makeTitleSlotHost(), []);
  const proseRef = useRef<HTMLDivElement>(null);
  const hasUnderTitle = underTitle != null;
  useLayoutEffect(() => {
    const prose = proseRef.current;
    if (!hasUnderTitle || !readOnly || !prose) return;
    return keepTitleSlot(prose, readingSlot);
  }, [hasUnderTitle, readOnly, readingSlot]);
  const underTitleNode =
    typeof underTitle === 'function'
      ? underTitle({
          reviewedMarkdown: () => {
            if (readOnly) return markdown;
            const content = rootRef.current?.querySelector<HTMLElement>('.cm-content');
            return content ? EditorView.findFromDOM(content)?.state.doc.toString() : undefined;
          },
        })
      : underTitle;

  const editor = (
    <div className="folio-editor" data-mode={readOnly ? 'reading' : 'live'} ref={rootRef}>
      <div className="folio-editor__chrome">
        {!readOnly && chromeStart != null && (
          <div className="folio-editor__chrome-start">{chromeStart}</div>
        )}
        {comments.button}
        <ConnectionBadge status={status} peers={peers} />
        {readOnly ? <span className="folio-editor__readonly">{t('readonly')}</span> : <PanelToggle />}
        <PanelVisibilityToggle />
      </div>

      {underTitleNode != null && createPortal(underTitleNode, readOnly ? readingSlot : editingSlot)}

      {readOnly ? (
        <div className="folio-editor__reading">
          <div className="folio-editor__prose" ref={proseRef}>
            {synced || markdown ? (
              <Markdown
                live
                markdown={markdown}
                space={space}
                pagePath={pagePath}
                pageId={pageId}
                shareToken={shareToken}
                shareLinksPageId={shareToken ? pageId : undefined}
              />
            ) : (
              <p className="folio-editor__hint">{t(unavailableOffline ? 'unavailableOffline' : 'loadingPage')}</p>
            )}
          </div>
        </div>
      ) : unavailableOffline ? (
        // Not an empty editor: an empty page one can type into would read as
        // «the page is empty», and what is typed there would land on top of
        // the real text when the connection returns.
        <p className="folio-editor__hint">{t('unavailableOffline')}</p>
      ) : session && (synced || session.ytext.length > 0) ? (
        <CodeMirrorHost
          key={pageId}
          session={session}
          synced={synced}
          space={space}
          pagePath={pagePath}
          pageId={pageId}
          title={title}
          canRepairTitle={synced && !lightFootprint}
          guardTitle={!lightFootprint}
          shareToken={shareToken}
          services={services}
          emojiFavourites={favorites}
          comments={comments.editor}
          underTitle={hasUnderTitle ? editingSlot : undefined}
        />
      ) : (
        <p className="folio-editor__hint">{t('connecting')}</p>
      )}

      {mermaid.request ? <MermaidModal request={mermaid.request} onClose={mermaid.close} /> : null}
    </div>
  );

  // The panel is the editor's sibling, not its child: `.folio-editor` is a size container (a fixed-position
  // descendant would be placed against it) and scrolls its own text. Chosen by the prop alone, never by whether
  // comments exist yet, so the editor is not remounted when the list arrives.
  if (!commentsOffered) return editor;
  return (
    <div className="folio-editor-frame">
      {editor}
      {comments.panel}
    </div>
  );
}

/** The element the properties are portaled into under the title (reading and editing each get their own). */
function makeTitleSlotHost(): HTMLElement {
  const host = document.createElement('div');
  host.className = 'folio-title-slot';
  host.dataset.tour = 'properties'; // the «what's new» tour points here (onboarding/whatsNewSteps.ts)
  return host;
}

/**
 * Whether the editor's command panel is currently shown.
 *
 * The value lives in pin-toolbar.ts — the panel is a CodeMirror field inside a
 * view this component does not own, and in reading mode there is no view at
 * all. `useSyncExternalStore` rather than a `useState`/`useEffect` pair so the
 * button cannot render one frame of a stale state after a hotkey press.
 */
function useToolbarPinned(): boolean {
  return useSyncExternalStore(subscribeToolbarPinned, toolbarPinnedNow, () => true);
}

function PanelToggle() {
  const { t } = useTranslation(NS);
  const shown = useToolbarPinned();
  // One name for both states on purpose: `aria-pressed` is what says which way
  // it currently sits, and a button whose name changes under the user is one
  // they cannot refer back to ("click Show the command panel" stays true).
  const label = t('toolbar.show', { key: toolbarHotkeyLabel() });

  return (
    <button
      type="button"
      className="folio-editor__panel-toggle"
      aria-pressed={shown}
      aria-label={label}
      title={label}
      onClick={() => toggleToolbarPinned()}
    >
      {/* A panel docked to the top of a frame — the strip this shows and hides. */}
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M3 5h18v14H3z" />
        <path d="M3 10h18" />
      </svg>
    </button>
  );
}

/**
 * The collab indicator. Round 27 shrank it to the dot: the "connected" wording
 * moved into the tooltip and into the accessible name, which is also what pays
 * for the panel button next to it on a 375px row.
 *
 * Two things had to survive losing the text.
 *
 * The name: there is no longer any text node to read, so the dot is declared a
 * graphic (`role="img"`) with the same sentence as its `aria-label`. A screen
 * reader announces "connected" / "no connection" exactly as it did before.
 *
 * The state, without colour: green-against-red is precisely the pair a
 * red-green colour-blind reader cannot separate, and this dot is the only thing
 * on the row telling them whether what they type is reaching anyone. So the
 * *shape* carries the state — a filled disc connected, an open ring
 * connecting, a struck-through ring offline — and colour is reinforcement
 * rather than the signal. A hover tooltip cannot be the answer on its own: it
 * is unreachable on a touch screen, which is the layout that pushed for this
 * change in the first place.
 */
function ConnectionBadge({ status, peers }: { status: ConnectionStatus; peers: number }) {
  const { t } = useTranslation(NS);
  const state = t(`status.${status}`);
  const title = t('status.title', { state });
  // The peer count used to be its own faint span on the row; with the row down
  // to a dot it rides along in the tooltip instead of disappearing.
  const label =
    status === 'connected' && peers > 0
      ? `${title} ${t('status.peers', { count: peers })}`
      : status === 'unsaved'
        ? `${title}. ${t('status.unsavedHint')}`
        : title;

  return (
    <span className="folio-editor__status" data-status={status} role="img" aria-label={label} title={label}>
      <svg className="folio-editor__dot" viewBox="0 0 12 12" aria-hidden="true">
        {status === 'connected' ? (
          <circle cx="6" cy="6" r="4" fill="currentColor" />
        ) : (
          <circle cx="6" cy="6" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
        )}
        {status === 'offline' ? (
          <path d="M3.2 8.8 8.8 3.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        ) : null}
        {status === 'unsaved' ? <path d="M6 3.4v3.2M6 8.4v.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /> : null}
      </svg>
      {/* Not saved is the one state a dot must not carry alone: the person is
          typing text that is not reaching the server right now. */}
      {status === 'unsaved' ? (
        <span className="folio-editor__status-text" aria-hidden="true">
          {t('status.unsavedShort')}
        </span>
      ) : null}
    </span>
  );
}

interface HostProps {
  session: CollabSession;
  synced: boolean;
  space: string;
  pagePath: string;
  pageId: string;
  title?: string;
  canRepairTitle: boolean;
  /** Include the H1 guard (protectPageTitle); off in a light-footprint space. */
  guardTitle: boolean;
  shareToken?: string;
  services: EditorServices;
  emojiFavourites: readonly string[];
  comments?: EditorComments;
  /** The host drawn as a block under the H1 (title-slot.ts). */
  underTitle?: HTMLElement;
}

function CodeMirrorHost({ session, synced, space, pagePath, pageId, title, canRepairTitle, guardTitle, shareToken, services, emojiFavourites, comments, underTitle }: HostProps) {
  const footer = useMemo(() => {
    if (shareToken) return null;
    const host = document.createElement('div');
    host.className = 'folio-editor__backlinks';
    return host;
  }, [shareToken]);
  const navigate = useNavigate();
  const location = useLocation();
  const shareAsGuest = Boolean(shareToken && new URLSearchParams(location.search).get('as') === 'guest');
  const { id: routeId, pageId: sharedPageId } = useParams();
  const targetId = routeId ?? sharedPageId;
  const hash = (targetId && targetId !== pageId) || /^\/compare\/?$/i.test(location.pathname) ? '' : location.hash;
  const [missingName, setMissingName] = useState<string | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const { mountMarkdown, portals } = useMarkdownPortals(space, pagePath, pageId, shareToken);
  const previewCompartment = useMemo(() => new Compartment(), []);
  const emojiCompartment = useMemo(() => new Compartment(), []);
  const legacyTitle = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    legacyTitle.current = canRepairTitle ? title : undefined;
  }, [canRepairTitle, title]);


  useEffect(() => {
    const parent = hostRef.current;
    if (!parent) return;

    const view = new EditorView({
      state: EditorState.create({
        // The Yjs binding takes over from here; seed with what the doc holds now.
        doc: session.ytext.toString(),
        extensions: [
          markdownEditorExtensions(),
          livePreview,
          // Must run before assetUploads(): domEventHandlers tries `paste`
          // handlers in this order and stops at the first `true`.
          markdownPasteChooser(),
          assetUploads(),
          // Live edit copy/cut: markdown (with the folded markers) + rendered HTML.
          copyMarkdown,
          i18nReload,
          linkPreview(),
          mentions(),
          todoHighlight(),
          guardTitle ? protectPageTitle(() => legacyTitle.current) : [],
          selectTitleOnDoubleClick(),
          underTitle ? pageSlot(underTitle, 'under-title') : [],
          footer ? pageSlot(footer, 'footer') : [],
          editorServicesFacet.of(services),
          previewCompartment.of(livePreviewConfig(true, { space, pagePath, pageId, shareToken, shareAsGuest, mountMarkdown, navigate, wikilinks: WIKILINKS_PENDING, offerWikilink: setMissingName })),
          emojiCompartment.of(emojiFavouritesFacet.of(emojiFavourites)),
          commentHighlights,
          keymap.of(yUndoManagerKeymap),
          // Not y-codemirror's own yCollab: its sync plugin is switched off for
          // good by the first exception, and the editor then keeps taking text
          // that never reaches the document (collab-sync.ts).
          folioCollab(session.ytext, session.provider.awareness, { undoManager: session.undoManager }),
        ],
      }),
      parent,
    });
    viewRef.current = view;
    setMountedEditorView(view);
    const detachRemotePresence = attachRemotePresenceExpiry(view.dom, session.provider.awareness);

    return () => {
      detachRemotePresence();
      viewRef.current = null;
      clearMountedEditorView(view);
      view.destroy();
    };
  }, [session, services, previewCompartment, emojiCompartment, guardTitle, underTitle, footer]);

  // After the view effect above: a fresh view is given its comment ranges once it exists.
  useCommentsInView(viewRef, session, comments);

  const queryClient = useQueryClient();
  // The H1 IS the title: after the user edits it, the server re-indexes the
  // page (and may auto-rename its slug) on the ~800ms collab flush. Nothing
  // else tells the sidebar tree, breadcrumbs or document.title about it, so
  // nudge the react-query caches a little after the flush — twice, in case
  // the first refetch lands before the flush + rescan finished.
  useEffect(() => {
    if (!pageId) return;
    let lastH1 = session.ytext.toString().split('\n', 1)[0];
    const timers: ReturnType<typeof setTimeout>[] = [];
    const refresh = () => {
      queryClient.invalidateQueries({ queryKey: ['page', pageId] });
      queryClient.invalidateQueries({ queryKey: ['tree', space] });
    };
    const onChange = () => {
      const h1 = session.ytext.toString().split('\n', 1)[0];
      if (h1 === lastH1) return;
      lastH1 = h1;
      for (const t of timers.splice(0)) clearTimeout(t);
      timers.push(setTimeout(refresh, 2000), setTimeout(refresh, 6000));
    };
    session.ytext.observe(onChange);
    return () => {
      session.ytext.unobserve(onChange);
      for (const t of timers.splice(0)) clearTimeout(t);
    };
  }, [session, pageId, space, queryClient]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: emojiCompartment.reconfigure(emojiFavouritesFacet.of(emojiFavourites)),
    });
  }, [emojiFavourites, emojiCompartment]);

  // Images the index resolved by name (`![](x.png)` -> `Attachments/x.png`): the page's typed links, asked once per page
  // (a share link asks its own route).
  const [wikilinks, setWikilinks] = useState<WikilinkContext>(WIKILINKS_PENDING);
  const attachment = wikilinks.status === 'ready' ? wikilinks.resolveAttachment : undefined;
  useEffect(() => {
    setWikilinks(WIKILINKS_PENDING);
    if (!pageId) return;
    let cancelled = false;
    const known = !shareToken && cachedPageLinks(pageId);
    if (known) setWikilinks(wikilinkContextFromLinks(known));
    fetchPageLinks(pageId, undefined, shareToken).then(
      (links) => {
        if (!cancelled) setWikilinks(wikilinkContextFromLinks(links, Boolean(shareToken)));
      },
      () => {
        if (!cancelled && !known) setWikilinks(WIKILINKS_UNAVAILABLE);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [pageId, shareToken]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: previewCompartment.reconfigure(livePreviewConfig(true, { space, pagePath, pageId, shareToken, shareAsGuest, attachment, mountMarkdown, navigate, wikilinks, offerWikilink: setMissingName })),
    });
  }, [session, space, pagePath, pageId, shareToken, shareAsGuest, attachment, mountMarkdown, navigate, wikilinks, previewCompartment]);

  const scrolled = useRef<{ view: EditorView; hash: string } | null>(null);
  const releaseScroll = useRef<() => void>(undefined);
  useEffect(() => () => releaseScroll.current?.(), [hash, session]);
  useEffect(() => {
    if (!hash) {
      scrolled.current = null;
      return;
    }
    const view = viewRef.current;
    if (!view || (!synced && !session.ytext.length)) return;
    if (scrolled.current?.view === view && scrolled.current.hash === hash) return;
    if (!scrollToDocumentFragment(view, hash)) return;
    scrolled.current = { view, hash };
    releaseScroll.current?.();
    releaseScroll.current = holdScroll(view.contentDOM, () => scrollToDocumentFragment(view, hash));
  }, [hash, session, synced]);

  return (
    <>
      <div className="folio-editor__surface" ref={hostRef} />
      {portals}
      {missingName !== null && (
        <WikilinkOffer name={missingName} pagePath={pagePath}
          createPage={shareToken ? undefined : input => api.createPage({ space, ...input, kind: 'doc' })}
          close={() => setMissingName(null)} showHint={message => { if (viewRef.current) showToast(viewRef.current, message); }} />
      )}
      {footer && createPortal(<Backlinks pageId={pageId} />, footer)}
    </>
  );
}
