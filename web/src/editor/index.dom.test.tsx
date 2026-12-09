// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { EditorView } from '@codemirror/view';

/**
 * `vi.hoisted` because the mock factory below is hoisted above every import and
 * cannot close over an ordinary `const`. Mutable so a test can say what the
 * collab socket is doing — the connection dot has three states and they are the
 * whole point of the last describe block.
 */
const collab = vi.hoisted(() => ({ status: 'connected', peers: 0, session: null as unknown }));

vi.mock('./collab', () => ({
  // null (still connecting) unless a test hands in a session over a real Y.Doc.
  useCollabSession: () => collab.session,
  useConnectionStatus: () => collab.status,
  useSynced: () => true,
  usePeerCount: () => collab.peers,
  useDocumentText: () => '# Page body',
}));

vi.mock('../markdown', () => ({
  Markdown: ({ markdown }: { markdown: string }) => <p className="mock-markdown">{markdown}</p>,
}));

vi.mock('../emoji', () => ({ useEmojiFavorites: () => ({ favorites: [] as string[] }) }));

// Before the editor's own i18n module, which only initialises i18next when
// nobody else has — the React binding has to be in place for useTranslation.
await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources: {},
  interpolation: { escapeValue: false },
});

const { PageEditor } = await import('./index');
// The panel's own state, which the chrome button renders from and writes to.
// `toggleToolbarPinned` here stands in for what the ⌥⇧P handler does inside the
// editor — no CodeMirror view is mounted in this file, so the shortcut itself is
// exercised in pin-toolbar-hotkey.dom.test.ts, on the same channel.
const { toggleToolbarPinned, toolbarHotkeyLabel, toolbarPinnedNow } = await import('./pin-toolbar');

const TOOLBAR_KEY = 'folio.editor.toolbar';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
  document.querySelectorAll('.folio-tablemenu').forEach((menu) => menu.remove());
  localStorage.clear();
  collab.status = 'connected';
  collab.peers = 0;
  collab.session = null;
});

function mount(
  props: { readOnly?: boolean; chromeStart?: boolean; title?: string; lightFootprint?: boolean; slots?: boolean; url?: string } = {},
): HTMLElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  // PageEditor reads useQueryClient() for paste-chooser.ts's "create a child
  // page" service — no query actually runs in these chrome-row tests.
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[props.url ?? '/']}>
        <QueryClientProvider client={queryClient}>
          <PageEditor
            pageId="PAGE1"
            space="eng"
            pagePath="a/b.md"
            title={props.title}
            lightFootprint={props.lightFootprint}
            collabUrl="ws://localhost/collab"
            readOnly={props.readOnly ?? false}
            underTitle={props.slots ? <div data-testid="under">Properties (2)</div> : undefined}
            chromeStart={props.chromeStart ? <button type="button">Add a cover</button> : undefined}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  return container;
}

const panelToggle = (container: HTMLElement): HTMLButtonElement | null =>
  container.querySelector<HTMLButtonElement>('.folio-editor__panel-toggle');

const statusBadge = (container: HTMLElement): HTMLElement | null =>
  container.querySelector<HTMLElement>('.folio-editor__status');

function liveSession(text: string) {
  const doc = new Y.Doc();
  const ytext = doc.getText('content');
  ytext.insert(0, text);
  const user = { name: 'Tester', color: '#123456', colorLight: '#12345633' };
  return { doc, ytext, provider: { awareness: new Awareness(doc) }, undoManager: new Y.UndoManager(ytext), user };
}

describe('PageEditor document access', () => {
  it('edits the opened document in place without choosing a mode or taking focus on arrival', () => {
    const session = liveSession('# Page\n\nFirst paragraph');
    collab.session = session;
    localStorage.setItem('folio.editor.mode', 'source');
    const container = mount();
    const content = container.querySelector<HTMLElement>('.cm-content[contenteditable="true"]');
    expect(content).not.toBeNull();
    expect(document.activeElement).not.toBe(content);
    expect(container.querySelector('.folio-editor__modes, .folio-editor__mode-menu')).toBeNull();
    const view = EditorView.findFromDOM(content!)!;
    act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: '.' }, userEvent: 'input.type' }));
    expect(session.ytext.toString()).toBe('# Page\n\nFirst paragraph.');
  });

  it('reauthorizes the existing connection when a reader gains edit access', () => {
    const session = liveSession('# Page body');
    const provider = Object.assign(session.provider, { wsconnected: true, disconnect: vi.fn(), connect: vi.fn() });
    collab.session = session;
    function Page() {
      const [readOnly, setReadOnly] = useState(true);
      return <>
        <button data-access onClick={() => setReadOnly(false)}>Grant access</button>
        <PageEditor pageId="PAGE1" space="eng" pagePath="Page.md" collabUrl="ws://localhost/collab" readOnly={readOnly} />
      </>;
    }
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    mounted.push({ root, container });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    act(() => root.render(<MemoryRouter><QueryClientProvider client={client}><Page /></QueryClientProvider></MemoryRouter>));
    expect(provider.disconnect).not.toHaveBeenCalled();
    act(() => container.querySelector<HTMLButtonElement>('[data-access]')!.click());
    expect(provider.disconnect).toHaveBeenCalledOnce();
    expect(provider.connect).toHaveBeenCalledOnce();
    expect(session.ytext.toString()).toBe('# Page body');
  });

  it('shows a reader the rendered body and leaves out editing controls', () => {
    collab.session = liveSession('# Page body');
    const container = mount({ readOnly: true, chromeStart: true });
    expect(container.querySelector('.mock-markdown')?.textContent).toBe('# Page body');
    expect(container.querySelector('[contenteditable=true], .folio-editor__panel-toggle, .folio-editor__chrome-start')).toBeNull();
    expect(container.querySelector('.folio-editor__modes, .folio-editor__mode-menu')).toBeNull();
    expect(container.querySelector('.folio-editor__readonly')).not.toBeNull();
  });
});

it('stays at the section the address names while the text grows, until the reader moves', () => {
  const resized = new Set<() => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: () => void) {}
    observe(node: Element) { if (node.matches('.cm-content')) resized.add(this.callback); }
    unobserve() {}
    disconnect() { resized.delete(this.callback); }
  });
  const scroll = vi.spyOn(EditorView, 'scrollIntoView');
  const grow = () => {
    scroll.mockClear();
    act(() => { for (const callback of resized) callback(); });
    return scroll.mock.calls.map(([pos]) => pos);
  };
  try {
    const text = '# Page\n\n![](a.png)\n\n## Part two\n\ntext';
    collab.session = liveSession(text);
    mount({ url: '/s/eng/p/PAGE1#part-two' });
    expect(scroll).toHaveBeenCalled();
    expect(grow()).toEqual([text.indexOf('## Part two')]);
    window.dispatchEvent(new WheelEvent('wheel'));
    expect(grow()).toEqual([]);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

describe('PageEditor title repair', () => {
  it('leaves a legacy document alone on open and restores its missing title on the first edit', () => {
    const session = liveSession('Body without a heading.\n');
    collab.session = session;
    const container = mount({ title: 'Page' });
    expect(session.ytext.toString()).toBe('Body without a heading.\n');
    const view = EditorView.findFromDOM(container.querySelector('.cm-content')!)!;
    act(() => view.dispatch({ changes: { from: 4, insert: ' text' }, userEvent: 'input.type' }));
    expect(session.ytext.toString()).toBe('# Page\n\nBody text without a heading.\n');
  });
  it('waits for a local edit before repairing a title, including edits from a toolbar', () => {
    const session = liveSession('Body');
    collab.session = session;
    const container = mount({ title: 'Page' });
    const view = EditorView.findFromDOM(container.querySelector('.cm-content')!)!;
    act(() => session.ytext.insert(4, ' from a peer'));
    expect(session.ytext.toString()).toBe('Body from a peer');
    act(() => view.dispatch({ changes: { from: 0, to: 4, insert: '**Body**' } }));
    expect(session.ytext.toString()).toBe('# Page\n\n**Body** from a peer');
  });

  it('leaves an H1 below a blank line alone (no duplicate heading)', () => {
    const session = liveSession('\n# Tabs\n\nBody.\n');
    collab.session = session;
    mount({ title: 'Tabs' });
    expect(session.ytext.toString()).toBe('\n# Tabs\n\nBody.\n');
  });

  it('inserts nothing in a light-footprint space', () => {
    const session = liveSession('Body without a heading.\n');
    collab.session = session;
    const container = mount({ title: 'Page', lightFootprint: true });
    expect(container.querySelector('.cm-editor')).not.toBeNull();
    expect(session.ytext.toString()).toBe('Body without a heading.\n');
  });
});

describe('PageEditor under-title slot', () => {
  it('leaves the chrome row to the editor itself and puts the slot in the page, not above it', () => {
    const container = mount({ readOnly: true, slots: true });
    const chrome = container.querySelector('.folio-editor__chrome')!;
    expect(chrome.textContent).not.toContain('Properties (2)');
    const under = container.querySelector('[data-testid="under"]')!;
    expect(under.closest('.folio-title-slot')?.parentElement?.classList.contains('folio-editor__prose')).toBe(true);
    expect(mount().querySelector('.folio-title-slot')).toBeNull();
  });

  it('places editable properties inside the document for an editor', () => {
    collab.session = liveSession('# Page\n\nBody');
    const container = mount({ slots: true });
    expect(container.querySelector('.cm-content .folio-title-slot [data-testid="under"]')?.textContent).toBe('Properties (2)');
  });
});

describe('PageEditor chrome-start slot', () => {
  it('shows page controls to editors on arrival', () => {
    const container = mount({ chromeStart: true });
    expect(container.querySelector('.folio-editor__chrome-start')).not.toBeNull();
    expect(container.textContent).toContain('Add a cover');
  });

  it('stays hidden for a read-only page, which is always reading', () => {
    const container = mount({ chromeStart: true, readOnly: true });

    expect(container.querySelector('.folio-editor__chrome-start')).toBeNull();
  });
});

describe('PageEditor command-panel button', () => {
  it('stands in the editor chrome', () => {
    const container = mount();

    const row = container.querySelector('.folio-editor__chrome')!;
    expect(panelToggle(container)).not.toBeNull();
    expect(row.contains(panelToggle(container))).toBe(true);
  });

  it('says what it does and names the shortcut, for a pointer and a screen reader', () => {
    const button = panelToggle(mount())!;

    expect(button.getAttribute('aria-label')).toBe(`Show the command toolbar (${toolbarHotkeyLabel()})`);
    expect(button.title).toBe(button.getAttribute('aria-label'));
  });

  it('shows the panel state, and toggles it on a click', () => {
    const container = mount();
    const button = panelToggle(container)!;

    // Pinned is the default, so the button starts pressed.
    expect(button.getAttribute('aria-pressed')).toBe('true');

    act(() => button.click());

    expect(toolbarPinnedNow()).toBe(false);
    expect(localStorage.getItem(TOOLBAR_KEY)).toBe('off');
    expect(button.getAttribute('aria-pressed')).toBe('false');

    act(() => button.click());

    expect(toolbarPinnedNow()).toBe(true);
    expect(button.getAttribute('aria-pressed')).toBe('true');
  });

  it('opens already unpressed on a page left with the panel hidden', () => {
    localStorage.setItem(TOOLBAR_KEY, 'off');

    expect(panelToggle(mount())!.getAttribute('aria-pressed')).toBe('false');
  });

  it('follows a toggle it did not make — the ⌥⇧P press inside the editor', () => {
    // The shortcut runs against the CodeMirror view, which this file does not
    // mount; `toggleToolbarPinned` is the same write on the same channel. What
    // matters here is that the button re-renders instead of sitting stale.
    const button = panelToggle(mount())!;
    expect(button.getAttribute('aria-pressed')).toBe('true');

    act(() => toggleToolbarPinned());

    expect(button.getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps working after a remount, so the subscription is not left dangling', () => {
    const first = mount();
    act(() => panelToggle(first)!.click());

    const entry = mounted.pop()!;
    act(() => entry.root.unmount());
    entry.container.remove();

    const second = mount();
    expect(panelToggle(second)!.getAttribute('aria-pressed')).toBe('false');
    act(() => panelToggle(second)!.click());
    expect(toolbarPinnedNow()).toBe(true);
  });

  it('is left out for a reader who cannot edit', () => {
    expect(panelToggle(mount({ readOnly: true }))).toBeNull();
  });
});

/**
 * Round 27. The badge used to read "connected" beside a coloured dot; the
 * owner asked for the dot alone with the wording on hover. Two things had to
 * survive that: a screen reader still has to hear the state, and a reader who
 * cannot tell green from red still has to see it.
 */
describe('PageEditor connection dot', () => {
  const dot = (container: HTMLElement): SVGSVGElement | null =>
    container.querySelector<SVGSVGElement>('.folio-editor__dot');

  it('shows the dot and no wording on the row', () => {
    const container = mount();

    expect(dot(container)).not.toBeNull();
    expect(container.querySelector('.folio-editor__chrome')!.textContent).not.toContain('connected');
  });

  it('still announces itself as connected', () => {
    const badge = statusBadge(mount())!;

    expect(badge.getAttribute('role')).toBe('img');
    expect(badge.getAttribute('aria-label')).toBe('Collaboration: connected');
    // Same sentence as the hover tooltip: one wording, two ways to reach it.
    expect(badge.getAttribute('title')).toBe(badge.getAttribute('aria-label'));
  });

  it('still announces itself as offline', () => {
    collab.status = 'offline';
    const badge = statusBadge(mount())!;

    expect(badge.getAttribute('aria-label')).toBe('Collaboration: offline');
    expect(badge.getAttribute('title')).toBe(badge.getAttribute('aria-label'));
  });

  it('announces the third state too, rather than falling back to a bare key', () => {
    collab.status = 'connecting';
    expect(statusBadge(mount())!.getAttribute('aria-label')).toBe('Collaboration: connecting');
  });

  it('tells the states apart by shape, not only by colour', () => {
    // The point: green-vs-red is the pair a red-green colour-blind reader
    // cannot separate, so the glyph itself has to differ. Connected is a filled
    // disc; the others are open rings, and offline is struck through.
    const connected = dot(mount())!;
    expect(connected.querySelector('circle')!.getAttribute('fill')).toBe('currentColor');
    expect(connected.querySelector('path')).toBeNull();

    collab.status = 'offline';
    const offline = dot(mount())!;
    expect(offline.querySelector('circle')!.getAttribute('fill')).toBe('none');
    expect(offline.querySelector('path')).not.toBeNull();

    collab.status = 'connecting';
    const connecting = dot(mount())!;
    expect(connecting.querySelector('circle')!.getAttribute('fill')).toBe('none');
    // Only offline carries the strike; connecting is a plain ring.
    expect(connecting.querySelector('path')).toBeNull();
  });

  it('keeps the state on the wrapper, which is what colours the glyph', () => {
    collab.status = 'offline';
    expect(statusBadge(mount())!.dataset.status).toBe('offline');
  });

  it('folds the peer count into the tooltip instead of dropping it', () => {
    collab.peers = 2;
    const badge = statusBadge(mount())!;

    expect(badge.getAttribute('aria-label')).toContain('connected');
    expect(badge.getAttribute('aria-label')).toContain('2');
    expect(badge.querySelector('.folio-editor__peers')).toBeNull();
  });

  it('leaves the peer count out when there is nobody else on the page', () => {
    expect(statusBadge(mount())!.getAttribute('aria-label')).toBe('Collaboration: connected');
  });
});
