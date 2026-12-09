// @vitest-environment jsdom
/**
 * <Markdown> with Obsidian-flavoured markdown (wave 2): the pieces that need a
 * component - one metadata request per page, the click on a wikilink, the
 * create offer, embedded notes with depth and cycles, tag chips, formulas.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18next from 'i18next';
import type { EmbedPayload, PageLinkRef } from '@shared/contracts';
import { Markdown, type MarkdownProps } from '../index';
import { clearPageLinksCache } from '../wikilinks';
import { clearEmbedCache } from '../EmbedView';
import { clearMentionIndex } from '../mentionIndex';
import { SEARCH_REQUEST_EVENT } from '../searchEvent';
import { link } from './render';

type Handler = (url: string) => { status?: number; body: unknown } | undefined;

/** A fetch that answers by URL; everything else is an empty 404. Returns the mock so calls can be counted. */
function stubFetch(handler: Handler) {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const answer = handler(url) ?? { status: 404, body: { error: 'not found' } };
    const status = answer.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => answer.body } as Response;
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

function Probe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.hash}`}</div>;
}

function renderPage(props: Partial<MarkdownProps> & { markdown: string }, entry = '/s/eng/p/HOST') {
  // The backlinks section of a page that has an id runs a react-query hook.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <Markdown space="eng" pagePath="notes/host.md" pageId="HOST" {...props} />
                <Probe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const hostLinks: PageLinkRef[] = [
  link({ linkPath: 'Note', syntax: 'wikilink', kind: 'page', targetPageId: 'P1' }),
  link({ linkPath: 'Note', syntax: 'wikilink', kind: 'page', targetPageId: 'P1', fragment: 'Part two', fragmentKind: 'heading', fragmentResolved: true }),
  link({ linkPath: 'Ghost', syntax: 'wikilink', kind: 'unresolved', targetPath: 'Ghost.md' }),
];

beforeEach(async () => {
  await i18next.changeLanguage('en');
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearPageLinksCache();
  clearEmbedCache();
  clearMentionIndex();
});

describe('<Markdown> wikilinks', () => {
  it('asks for the page metadata once, however many links the page has, and not at all without any', async () => {
    const fetchMock = stubFetch((url) => (url === '/api/pages/HOST/meta' ? { body: { links: hostLinks } } : undefined));
    renderPage({ markdown: '[[Note]] [[Note]] [[Ghost]] [[Note#Part two]]' });
    await waitFor(() => expect(document.querySelector('a[data-wikilink-state="page"]')).not.toBeNull());
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/meta'))).toHaveLength(1);

    cleanup();
    fetchMock.mockClear();
    renderPage({ markdown: 'No links here, only #tags.' });
    await act(async () => {});
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/meta'))).toHaveLength(0);
  });

  it('navigates to the page, with the heading after #, on click', async () => {
    stubFetch((url) => (url === '/api/pages/HOST/meta' ? { body: { links: hostLinks } } : undefined));
    renderPage({ markdown: 'Go to [[Note#Part two|part two]].' });
    const anchor = await waitFor(() => {
      const el = document.querySelector<HTMLAnchorElement>('a[data-wikilink-state="page"]');
      if (!el) throw new Error('not resolved yet');
      return el;
    });
    fireEvent.click(anchor);
    expect(screen.getByTestId('location').textContent).toBe('/s/eng/p/P1#part-two');
  });

  it('offers to create a page that does not exist, and opens it once created', async () => {
    stubFetch((url) => (url === '/api/pages/HOST/meta' ? { body: { links: hostLinks } } : undefined));
    const onCreatePage = vi.fn(async () => ({ id: 'NEW1', space: 'eng' }));
    renderPage({ markdown: 'A [[Ghost]] link', canCreate: true, onCreatePage });
    const ghost = await waitFor(() => {
      const el = document.querySelector<HTMLAnchorElement>('a[data-wikilink-state="unresolved"]');
      if (!el) throw new Error('not resolved yet');
      return el;
    });
    fireEvent.click(ghost);
    const create = await screen.findByRole('button', { name: 'Create page “Ghost”' });
    fireEvent.click(create);
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/s/eng/p/NEW1'));
    expect(onCreatePage).toHaveBeenCalledWith({ parentPath: 'notes', title: 'Ghost', fileStem: 'Ghost' });
  });

  it('only says the page does not exist when the reader may not create pages', async () => {
    stubFetch((url) => (url === '/api/pages/HOST/meta' ? { body: { links: hostLinks } } : undefined));
    renderPage({ markdown: 'A [[Ghost]] link', canCreate: false });
    const ghost = await waitFor(() => {
      const el = document.querySelector<HTMLAnchorElement>('a[data-wikilink-state="unresolved"]');
      if (!el) throw new Error('not resolved yet');
      return el;
    });
    fireEvent.click(ghost);
    expect(await screen.findByText('Page “Ghost” does not exist')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Create page/ })).toBeNull();
  });

  it('draws the words and asks nothing where there is no session (a share link)', async () => {
    const fetchMock = stubFetch(() => undefined);
    renderPage({ markdown: 'A [[Note]] link', shareToken: 'tok' });
    await act(async () => {});
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/meta'))).toHaveLength(0);
    expect(document.querySelector('.folio-wikilink--static')?.textContent).toBe('Note');
  });

  it('opens shared document and table links within the guest preview', async () => {
    const copied = location.origin + '/s/eng/p/P1';
    const links = [
      link({ syntax: 'md', linkPath: '../Note.md', kind: 'page', targetPageId: 'P1' }),
      link({ syntax: 'reference', linkPath: copied, kind: 'page', targetPageId: 'P1' }),
      ...hostLinks,
    ];
    const requests = stubFetch(url => url === '/api/share/tok/links?page=HOST' ? { body: { links } } : undefined);
    const markdown = [
      '[[Note#Part two|Read more]]', '',
      '| Resources |', '| --- |', '| [**Guide**](../Note.md#start) |', '| [Copied][ref] |',
      '| [Website](https://example.com/) |', '', '[ref]: ' + copied + '#start',
    ].join('\n');
    renderPage({ markdown, shareToken: 'tok', shareLinksPageId: 'HOST', pageId: undefined }, '/share/tok?as=guest');
    const target = '/share/tok/p/P1?as=guest';
    await waitFor(() => expect(screen.getByRole('link', { name: 'Guide' }).getAttribute('href')).toBe(target + '#start'));
    expect(screen.getByRole('link', { name: 'Copied' }).getAttribute('href')).toBe(target + '#start');
    expect(screen.getByRole('link', { name: 'Read more' }).getAttribute('href')).toBe(target + '#part-two');
    expect(screen.getByRole('link', { name: 'Website' }).getAttribute('href')).toBe('https://example.com/');
    const label = screen.getByText('Guide');
    expect(label.closest('td')).toBeTruthy();
    expect(fireEvent.click(label, { metaKey: true })).toBe(true);
    expect(screen.getByTestId('location').textContent).toBe('/share/tok');
    fireEvent.click(label);
    expect(screen.getByTestId('location').textContent).toBe('/share/tok/p/P1#start');
    expect(requests.mock.calls.map(([url]) => url)).toEqual(['/api/share/tok/links?page=HOST']);
  });

  it('uses the anonymous links route on a public site', async () => {
    const fetchMock = stubFetch((url) =>
      url === '/api/public/spaces/eng/pages/HOST/links' ? { body: { links: [link({ linkPath: 'Note', syntax: 'wikilink', kind: 'page', targetPageId: 'P1' })] } } : undefined,
    );
    const publicSite = { space: 'eng', pageUrl: (id: string) => `/public/eng/p/${id}`, homeUrl: '/public/eng', resolvePath: async () => 'x' };
    renderPage({ markdown: '[[Note]]', publicSite });
    await waitFor(() => expect(document.querySelector('a[data-folio-nav="/public/eng/p/P1"]')).not.toBeNull());
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/public/spaces/eng/pages/HOST/links')).toBe(true);
  });

  it('scrolls to the heading named by the URL hash once it is drawn', async () => {
    stubFetch(() => undefined);
    renderPage({ markdown: '# Top\n\n## Part two\n\ntext' }, '/s/eng/p/HOST#part-two');
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    const scrolled = (Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>).mock.contexts[0] as HTMLElement;
    expect(scrolled.id).toBe('user-content-part-two');
  });

  it('scrolls to it again when the text changes its height, until the reader moves or leaves', async () => {
    stubFetch(() => undefined);
    const resized = new Set<() => void>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) {}
      observe(node: Element) { if (node.matches('.folio-markdown')) resized.add(this.callback); }
      unobserve() {}
      disconnect() { resized.delete(this.callback); }
    });
    const scroll = vi.mocked(Element.prototype.scrollIntoView);
    const grow = () => {
      scroll.mockClear();
      for (const callback of resized) callback();
      return scroll.mock.contexts.map((el) => (el as HTMLElement).id);
    };
    const { unmount } = renderPage({ markdown: '![](a.png)\n\n## Part two\n\ntext' }, '/s/eng/p/HOST#part-two');
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(grow()).toEqual(['user-content-part-two']);
    fireEvent.wheel(document.body);
    expect(grow()).toEqual([]);

    unmount();
    scroll.mockClear();
    renderPage({ markdown: '![](a.png)\n\n## Part two\n\ntext' }, '/s/eng/p/HOST#part-two').unmount();
    expect(scroll).toHaveBeenCalled();
    expect(grow()).toEqual([]);
  });

  it('leaves the page where it is when a text without that heading is drawn beside it', async () => {
    stubFetch(() => undefined);
    const scroll = vi.mocked(Element.prototype.scrollIntoView);
    const texts = (answer: boolean) => (
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/s/eng/p/HOST#part-two']}>
          <Markdown space="eng" pagePath="notes/host.md" markdown={'## Part two\n\ntext'} />
          {answer && <Markdown space="eng" pagePath="" markdown="An answer" />}
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { rerender } = render(texts(false));
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    scroll.mockClear();
    rerender(texts(true));
    await screen.findByText('An answer');
    expect(scroll).not.toHaveBeenCalled();
  });

  it.each([
    ['#C%23%20%26%20Go%20(2.0)', 'user-content-c-go-20'],
    ['#Part_two', 'user-content-Part_two'],
  ])('scrolls from %s to the anchor with that id, or else to the heading with that text', async (hash, id) => {
    stubFetch(() => undefined);
    renderPage({ markdown: '# Top\n\n## Parttwo\n\n<a id="Part_two"></a>\n\n## C# & Go (2.0)\n\ntext' }, `/s/eng/p/HOST${hash}`);
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    const scrolled = (Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>).mock.contexts[0] as HTMLElement;
    expect(scrolled.id).toBe(id);
  });

  it('does not take a fragment of punctuation for a heading of punctuation', async () => {
    stubFetch(() => undefined);
    renderPage({ markdown: '# Top\n\n## ?!\n\ntext' }, '/s/eng/p/HOST#...');
    await screen.findByText('?!');
    await act(async () => {});
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });

  it('scrolls to a ^block anchor, whatever the case of the id', async () => {
    stubFetch(() => undefined);
    renderPage({ markdown: 'Target paragraph ^Blk-1\n\nother' }, '/s/eng/p/HOST#^blk-1');
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    const scrolled = (Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>).mock.contexts[0] as HTMLElement;
    expect(scrolled.id).toBe('user-content-^Blk-1');
  });
});

describe('<Markdown> embeds', () => {
  const embedOf = (id: string, markdown: string, title = id): EmbedPayload => ({ id, space: 'eng', path: `notes/${id}.md`, title, markdown });

  it('draws the embedded note under a link to its source, asking with depth 1 and the fragment', async () => {
    const fetchMock = stubFetch((url) => {
      if (url === '/api/pages/HOST/meta') {
        return { body: { links: [link({ linkPath: 'Other', syntax: 'embed', kind: 'page', targetPageId: 'P2', fragment: 'Part', fragmentKind: 'heading', fragmentResolved: true })] } };
      }
      if (url.startsWith('/api/pages/P2/embed')) return { body: embedOf('P2', '## Part\n\nEmbedded **words**', 'Other note') };
      return undefined;
    });
    renderPage({ markdown: 'Intro\n\n![[Other#Part]]\n\nOutro' });
    expect(await screen.findByText('words')).toBeTruthy();
    const embedCall = fetchMock.mock.calls.map(([url]) => String(url)).find((url) => url.includes('/embed'))!;
    expect(embedCall).toBe('/api/pages/P2/embed?depth=1&fragment=Part');
    const title = document.querySelector<HTMLAnchorElement>('.folio-embed__title')!;
    expect(title.textContent).toContain('Other note');
    expect(title.getAttribute('data-folio-nav')).toBe('/s/eng/p/P2#part');
    fireEvent.click(title);
    expect(screen.getByTestId('location').textContent).toBe('/s/eng/p/P2#part');
  });

  it('cuts a cycle: a note that embeds the page it is shown in is not drawn again', async () => {
    stubFetch((url) => {
      if (url === '/api/pages/HOST/meta') return { body: { links: [link({ linkPath: 'Other', syntax: 'embed', kind: 'page', targetPageId: 'P2' })] } };
      if (url.startsWith('/api/pages/P2/embed')) return { body: embedOf('P2', 'Other says hi\n\n![[Host]]', 'Other') };
      if (url === '/api/pages/P2/meta') return { body: { links: [link({ linkPath: 'Host', syntax: 'embed', kind: 'page', targetPageId: 'HOST' })] } };
      return undefined;
    });
    renderPage({ markdown: '![[Other]]' });
    expect(await screen.findByText('Other says hi')).toBeTruthy();
    expect(await screen.findByText(/is already shown above/)).toBeTruthy();
  });

  it('stops at the depth limit without asking the server for a fourth level', async () => {
    const pages: Record<string, string> = { P2: 'two\n\n![[Three]]', P3: 'three\n\n![[Four]]', P4: 'four\n\n![[Five]]', P5: 'five' };
    const next: Record<string, [string, string]> = { P2: ['Three', 'P3'], P3: ['Four', 'P4'], P4: ['Five', 'P5'] };
    const fetchMock = stubFetch((url) => {
      if (url === '/api/pages/HOST/meta') return { body: { links: [link({ linkPath: 'Two', syntax: 'embed', kind: 'page', targetPageId: 'P2' })] } };
      const meta = /^\/api\/pages\/(P\d)\/meta$/.exec(url);
      if (meta && next[meta[1]]) return { body: { links: [link({ linkPath: next[meta[1]][0], syntax: 'embed', kind: 'page', targetPageId: next[meta[1]][1] })] } };
      const embed = /^\/api\/pages\/(P\d)\/embed/.exec(url);
      if (embed) return { body: embedOf(embed[1], pages[embed[1]]) };
      return undefined;
    });
    renderPage({ markdown: '![[Two]]' });
    expect(await screen.findByText('three')).toBeTruthy();
    expect(await screen.findByText('Embedded notes are shown up to 3 levels deep')).toBeTruthy();
    const embedCalls = fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/embed'));
    expect(embedCalls.map((u) => /depth=(\d)/.exec(u)![1]).sort()).toEqual(['1', '2', '3']);
  });

  it('says why a note cannot be drawn: gone, no access, section missing', async () => {
    stubFetch((url) => {
      if (url === '/api/pages/HOST/meta') {
        return {
          body: {
            links: [
              link({ linkPath: 'Gone', syntax: 'embed', kind: 'page', targetPageId: 'G1' }),
              link({ linkPath: 'Closed', syntax: 'embed', kind: 'page', targetPageId: 'C1' }),
              link({ linkPath: 'Cut', syntax: 'embed', kind: 'page', targetPageId: 'S1', fragment: 'Nope', fragmentKind: 'heading', fragmentResolved: false }),
            ],
          },
        };
      }
      if (url.startsWith('/api/pages/G1/embed')) return { status: 404, body: { error: 'page not found' } };
      if (url.startsWith('/api/pages/C1/embed')) return { status: 403, body: { error: 'requires viewer+ role on this page' } };
      if (url.startsWith('/api/pages/S1/embed')) return { status: 404, body: { error: 'fragment not found' } };
      return undefined;
    });
    renderPage({ markdown: '![[Gone]]\n\n![[Closed]]\n\n![[Cut#Nope]]' });
    expect(await screen.findByText('“Gone” was not found')).toBeTruthy();
    expect(await screen.findByText('You do not have access to “Closed”')).toBeTruthy();
    expect(await screen.findByText('The embedded section of “Cut” was not found')).toBeTruthy();
  });
});

describe('<Markdown> tags and formulas', () => {
  it('asks the app to search for a clicked #tag', () => {
    stubFetch(() => undefined);
    const listener = vi.fn();
    window.addEventListener(SEARCH_REQUEST_EVENT, listener);
    renderPage({ markdown: 'Planning #q4/launch now', pageId: undefined });
    fireEvent.click(document.querySelector('a[data-folio-tag]')!);
    window.removeEventListener(SEARCH_REQUEST_EVENT, listener);
    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({ query: 'tag:q4/launch' });
  });

  it('draws a formula with KaTeX, and keeps the TeX when it is invalid', async () => {
    stubFetch(() => undefined);
    renderPage({ markdown: 'Euler $e^{i\\pi}=-1$ and $$\\frac{a}{b}$$ and $\\badmacro{$', pageId: undefined });
    await waitFor(() => expect(document.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(2));
    expect(document.querySelector('.folio-math-display .katex-display')).not.toBeNull();
  });
});
