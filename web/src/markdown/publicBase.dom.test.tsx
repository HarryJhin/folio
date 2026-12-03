// @vitest-environment jsdom
/**
 * A ```base block on a public site: the view comes from the anonymous route for that page's own block, and its page
 * links land on the site's URLs. Without the page the block belongs to there is nothing to ask for, so a note shows.
 * The anonymous route answers 200 rows a call at most, so "Show more" stops there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18next from 'i18next';
import type { BaseQueryResponse } from '@shared/bases/types';
import { Markdown } from './index';
import type { MarkdownPublicSite } from './publicSite';
import en from './i18n/en.json';

const SOURCE = 'views:\n  - type: list\n    name: Posts\n    order: [file.name, description]';
const MARKDOWN = `# Home\n\n\`\`\`base\n${SOURCE}\n\`\`\`\n`;

const RESPONSE: BaseQueryResponse = {
  views: [{ name: 'Posts', type: 'list', supported: true }],
  view: 'Posts',
  layout: 'list',
  columns: [
    { id: 'file.name', label: 'file name', source: 'file', editable: false },
    { id: 'description', label: 'description', source: 'note', key: 'description', editable: false },
  ],
  rows: [
    {
      id: 'alpha-id',
      title: 'Alpha',
      path: 'posts/alpha.md',
      kind: 'doc',
      canEdit: false,
      cells: { 'file.name': { t: 'link', v: 'Alpha', path: 'posts/alpha.md', pageId: 'alpha-id' }, description: { t: 'text', v: 'Alpha summary' } },
    },
  ],
  total: 1,
  offset: 0,
  limit: 50,
  truncated: false,
  warnings: [],
};

const site: MarkdownPublicSite = {
  space: 'eng',
  pageUrl: (id) => `/public/eng/p/${id}`,
  homeUrl: '/public/eng',
  resolvePath: () => Promise.reject(new Error('not found')),
};

function renderMarkdown(pageId?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/public/eng']}>
        <Markdown markdown={MARKDOWN} space="eng" pagePath="index.md" pageId={pageId} publicSite={site} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await i18next.changeLanguage('en');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a ```base block on a public site', () => {
  it('runs the page’s own block through the anonymous route and links the rows to the site', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(RESPONSE), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const { findByText, container } = renderMarkdown('home-id');

    expect(await findByText('Alpha summary')).toBeTruthy();
    expect(container.querySelector('a[href="/public/eng/p/alpha-id"]')?.textContent).toBe('Alpha');
    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url]) => url)).toEqual(['/api/public/spaces/eng/pages/home-id/base-block']);
    expect(calls[0][1].credentials).toBe('omit');
    expect(JSON.parse(String(calls[0][1].body))).toEqual({ source: SOURCE, limit: 50 });
  });

  it('offers more rows up to the 200 a public call answers, and no further', async () => {
    const total = 300;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const limit = Math.min(JSON.parse(String(init?.body)).limit as number, 200);
      const rows = Array.from({ length: limit }, (_, i) => ({
        id: `p${i}`,
        title: `Post ${i}`,
        path: `posts/p${i}.md`,
        kind: 'doc',
        canEdit: false,
        cells: { 'file.name': { t: 'link', v: `Post ${i}`, path: `posts/p${i}.md`, pageId: `p${i}` } },
      }));
      return new Response(JSON.stringify({ ...RESPONSE, rows, total, limit }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderMarkdown('home-id');
    const rowCount = () => container.querySelectorAll('[data-testid="base-embed"] li').length;
    const showMore = () => container.querySelector<HTMLButtonElement>('[data-testid="base-embed"] > button');

    for (const shown of [50, 100, 150]) {
      await waitFor(() => expect(rowCount()).toBe(shown));
      fireEvent.click(showMore()!);
    }
    await waitFor(() => expect(rowCount()).toBe(200));
    expect(showMore()).toBeNull();
    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([, init]) => JSON.parse(String(init.body)).limit)).toEqual([50, 100, 150, 200]);
  });

  it('shows the note when it does not know the page the block belongs to', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { findByText } = renderMarkdown();
    expect(await findByText(en.base.unavailable)).toBeTruthy();
    await waitFor(() => expect(fetchMock).not.toHaveBeenCalled());
  });
});
