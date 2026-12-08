// @vitest-environment jsdom
/**
 * R23 tail — child navigation in the public share view. What must hold, per
 * the round's checklist: the payload's subtree renders as a compact tree,
 * navigating it stays inside /share/:token (client routing + the ?page=
 * fetch, never a session route), the current page is highlighted, and a
 * child arrives read-only.
 *
 * The heavy leaf surfaces (markdown renderer, CM6 editor, excalidraw) are
 * mocked — they have their own suites; this one is about the share shell's
 * routing/fetch/navigation behavior around them.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18next from 'i18next';
import type { BaseQueryResponse } from '@shared/bases/types';
import type { SharedPagePayload } from '@shared/contracts';
import { ApiError, api } from '../api';

vi.mock('../../markdown', () => ({
  Markdown: ({ markdown }: { markdown: string }) => <div data-testid="markdown-body">{markdown}</div>,
}));
vi.mock('../../editor', () => ({
  // data-readonly exposes the prop the fix/doc-share-role tests below assert
  // on — every other existing test only checks for the testid's presence.
  PageEditor: ({ readOnly }: { readOnly?: boolean }) => (
    <div data-testid="page-editor" data-readonly={readOnly ? 'true' : 'false'} />
  ),
}));
vi.mock('../../diagrams', () => ({
  BoardEditor: () => <div data-testid="board-editor" />,
}));

const { SharedPageView } = await import('./SharedPageView');

beforeAll(async () => {
  await i18next.changeLanguage('en');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const CHILDREN = [
  {
    id: 'c1',
    space: 'sp',
    path: 'manual/chapter.md',
    title: 'Chapter one',
    children: [{ id: 'g1', space: 'sp', path: 'manual/chapter/deep.md', title: 'Deep', children: [] }],
  },
  { id: 'b1', space: 'sp', path: 'manual/board.excalidraw.svg', title: 'Board', children: [] },
];

function docPayload(overrides: Partial<SharedPagePayload['page']>, extra: Partial<SharedPagePayload> = {}): SharedPagePayload {
  return {
    mode: 'view',
    spaceName: 'Space',
    page: {
      id: 'root1',
      space: 'sp',
      path: 'manual.md',
      title: 'Manual',
      kind: 'doc',
      markdown: '# Manual\n\nRoot body.',
      status: 'ok',
      updatedAt: '2026-08-27T00:00:00Z',
      ...overrides,
    } as SharedPagePayload['page'],
    ...extra,
  };
}

const WITH_TREE: Partial<SharedPagePayload> = { children: CHILDREN, rootPageId: 'root1' };

/** Routes fetch by full URL — the same stub-fetch idiom as PageTree.test.tsx, keyed per endpoint. */
function stubFetchByUrl(payloads: Record<string, SharedPagePayload | BaseQueryResponse>) {
  const fetchMock = vi.fn((input: unknown) => {
    const url = String(input);
    const payload = payloads[url];
    if (!payload) {
      return Promise.resolve({ ok: false, status: 404, statusText: '', json: () => Promise.resolve({ error: 'share link not found' }) });
    }
    return Promise.resolve({ ok: true, status: 200, statusText: '', json: () => Promise.resolve(payload) });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function renderShare(initialPath: string, queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/share/:token" element={<SharedPageView />} />
          <Route path="/share/:token/p/:pageId" element={<SharedPageView />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('SharedPageView file readers', () => {
  it('opens a shared PDF in the reader using the token on the encoded repository path', async () => {
    stubFetchByUrl({ '/api/share/t1': docPayload({ kind: 'pdf', path: 'files/Plan #1.pdf', title: 'Plan' }) });
    renderShare('/share/t1');
    const frame = await screen.findByTitle('Plan');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame.getAttribute('src')).toBe('/files/sp/files/Plan%20%231.pdf?share=t1');
  });

  it('loads a shared Office child through its own scoped file URL without sending session credentials', async () => {
    const fetchMock = stubFetchByUrl({
      '/api/share/t1?page=c1': docPayload({ id: 'c1', kind: 'office', path: 'files/Cost & date.xlsx' }, WITH_TREE),
    });
    renderShare('/share/t1/p/c1');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/files/sp/files/Cost%20%26%20date.xlsx?share=t1', {
      credentials: 'omit', cache: 'no-store',
    }));
  });
});

describe('shared bases', () => {
  it('opens a stored base and follows its result in the same guest preview', async () => {
    const base = docPayload({ id: 'catalog', kind: 'base', title: 'Catalog', path: 'Catalog.base' });
    const target = docPayload({ id: 'chapter', markdown: 'Inside the chapter' });
    const fetchMock = stubFetchByUrl({
      '/api/share/t1': base,
      '/api/share/t1/pages/catalog/base?limit=50': {
        view: 'Contents', views: [{ name: 'Contents', type: 'table', supported: true }], layout: 'table',
        columns: [{ id: 'file.name', label: 'Name', source: 'file', editable: false }],
        rows: [{ id: 'chapter', path: 'chapter.md', title: 'Chapter', kind: 'doc', canEdit: false,
          cells: { 'file.name': { t: 'link', v: 'Read chapter', pageId: 'chapter' } } }],
        total: 1, offset: 0, limit: 50, warnings: [], truncated: false,
      },
      '/api/share/t1?page=chapter': target,
    });
    renderShare('/share/t1?as=guest');
    const link = await screen.findByRole('link', { name: 'Read chapter' });
    expect(link.getAttribute('href')).toBe('/share/t1/p/chapter?as=guest');
    expect(fetchMock).toHaveBeenCalledWith('/api/share/t1/pages/catalog/base?limit=50', { credentials: 'omit' });
    fireEvent.click(link);
    expect((await screen.findByTestId('markdown-body')).textContent).toBe('Inside the chapter');
  });
});

describe('shared forms', () => {
  it.each([
    { isChild: false, isPublic: true, disabled: false },
    { isChild: false, isPublic: false, disabled: true },
    { isChild: true, isPublic: true, disabled: true },
  ])('gates submission for child=$isChild, public=$isPublic', async ({ isChild, isPublic, disabled }) => {
    const id = isChild ? 'c1' : 'root1';
    const markdown = `---\nfolio: form\nversion: 1\nid: ${id}\ntable: answers.table.md\ntitle: Survey\npublic: ${isPublic}\nfields: []\n---\n`;
    const fetch = stubFetchByUrl({
      [isChild ? '/api/share/t1?page=c1' : '/api/share/t1']: docPayload({ id, kind: 'form', markdown }, WITH_TREE),
    });
    renderShare(isChild ? '/share/t1/p/c1' : '/share/t1');
    const submit = await screen.findByRole<HTMLButtonElement>('button', { name: 'Submit' });
    expect(submit.disabled).toBe(disabled);
    fireEvent.submit(submit.form!);
    if (disabled) {
      expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/submit'))).toBe(false);
    } else {
      await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/share/t1/forms/root1/submit', expect.objectContaining({
        method: 'POST', credentials: 'omit', body: JSON.stringify({ values: {} }),
      })));
    }
  });
});

describe('SharedPageView — product mark', () => {
  it('shows the Folio mark without the product introduction', async () => {
    stubFetchByUrl({ '/api/share/t1': docPayload({}) });
    renderShare('/share/t1');
    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    expect(screen.getByRole('link', { name: 'Folio' }).getAttribute('href')).toBe('https://foliowiki.online');
    expect(screen.queryByText('What is Folio?')).toBeNull();
    expect(screen.queryByText('AI-friendly wiki for modern teams')).toBeNull();
  });
});

describe('SharedPageView — subtree navigation', () => {
  it('renders the compact tree next to the root page, root row highlighted, child rows linking under /share/:token', async () => {
    stubFetchByUrl({ '/api/share/t1': docPayload({}, WITH_TREE) });
    renderShare('/share/t1');

    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    expect(screen.getByTestId('markdown-body').textContent).toContain('Root body.');

    // Two nav copies exist (sm+ aside and the <md <details>) — assert on the aside's.
    const nav = screen.getAllByRole('navigation', { name: 'Pages' })[0];
    const links = Array.from(nav.querySelectorAll('a'));
    const hrefs = links.map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/share/t1'); // the root row
    expect(hrefs).toContain('/share/t1/p/c1');
    expect(hrefs).toContain('/share/t1/p/g1'); // grandchild nested in, not flattened away
    expect(hrefs).toContain('/share/t1/p/b1');

    const current = links.find((a) => a.getAttribute('aria-current') === 'page');
    expect(current?.getAttribute('href')).toBe('/share/t1'); // root highlighted
    expect(current?.textContent).toContain('Manual'); // labeled with the ROOT page's title
  });

  it('clicking a child navigates client-side, fetches ?page=<id>, shows the child, and moves the highlight', async () => {
    const fetchMock = stubFetchByUrl({
      '/api/share/t1': docPayload({}, WITH_TREE),
      '/api/share/t1?page=c1': docPayload(
        { id: 'c1', path: 'manual/chapter.md', title: 'Chapter one', markdown: '# Chapter\n\nChild body.' },
        WITH_TREE,
      ),
    });
    renderShare('/share/t1');
    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());

    const nav = screen.getAllByRole('navigation', { name: 'Pages' })[0];
    fireEvent.click(Array.from(nav.querySelectorAll('a')).find((a) => a.getAttribute('href') === '/share/t1/p/c1')!);

    await waitFor(() => expect(screen.getByTestId('markdown-body').textContent).toContain('Child body.'));
    expect(fetchMock).toHaveBeenCalledWith('/api/share/t1?page=c1');

    const after = screen.getAllByRole('navigation', { name: 'Pages' })[0];
    const current = Array.from(after.querySelectorAll('a')).find((a) => a.getAttribute('aria-current') === 'page');
    expect(current?.getAttribute('href')).toBe('/share/t1/p/c1');
    // Nav is still there on the child page (the payload re-carries the subtree).
    expect(Array.from(after.querySelectorAll('a')).map((a) => a.getAttribute('href'))).toContain('/share/t1');
  });

  it('a deep link straight to a child works, and its read-only pill reflects the server-forced view mode', async () => {
    stubFetchByUrl({
      '/api/share/t1?page=c1': docPayload(
        { id: 'c1', path: 'manual/chapter.md', title: 'Chapter one', markdown: '# Chapter\n\nDeep-linked child.' },
        WITH_TREE,
      ),
    });
    renderShare('/share/t1/p/c1');

    await waitFor(() => expect(screen.getByTestId('markdown-body').textContent).toContain('Deep-linked child.'));
    expect(screen.getByText(/View only/)).toBeTruthy();
    // Root row falls back to the generic label — the child payload doesn't carry the root's title.
    const nav = screen.getAllByRole('navigation', { name: 'Pages' })[0];
    const rootRow = Array.from(nav.querySelectorAll('a')).find((a) => a.getAttribute('href') === '/share/t1');
    expect(rootRow?.textContent).toContain('Root page');
  });

  it('a child BOARD renders the static view (never BoardEditor — its share plumbing saves the ROOT page)', async () => {
    stubFetchByUrl({
      '/api/share/t1?page=b1': docPayload(
        { id: 'b1', path: 'manual/board.excalidraw.svg', title: 'Board', kind: 'board', markdown: undefined, svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' },
        WITH_TREE,
      ),
    });
    renderShare('/share/t1/p/b1');

    await waitFor(() => expect(screen.getByRole('img', { name: 'Board' })).toBeTruthy());
    expect(screen.queryByTestId('board-editor')).toBeNull();
  });

  it('a single-page share (no children in the payload) renders no navigation at all — the pre-R23 layout', async () => {
    stubFetchByUrl({ '/api/share/t1': docPayload({}) });
    renderShare('/share/t1');

    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    expect(screen.queryByRole('navigation')).toBeNull();
  });
});

describe('SharedPageView document permissions', () => {
  it.each(['view', 'edit'] as const)('opens an anonymous %s link without a private session or role request', async (mode) => {
    const fetch = stubFetchByUrl({ '/api/share/t1': docPayload({}, { mode }) });
    renderShare('/share/t1');
    if (mode === 'edit') {
      expect((await screen.findByTestId('page-editor')).dataset.readonly).toBe('false');
    } else {
      expect(await screen.findByTestId('markdown-body')).toBeTruthy();
      expect(screen.queryByTestId('page-editor')).toBeNull();
    }
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/share/t1']);
  });

  it('makes a previously verified link read-only on a failed check, and removes it when revoked', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const fetch = vi.spyOn(api, 'getSharedPage').mockResolvedValue(docPayload({}, { mode: 'edit' }));
    renderShare('/share/t1', client);
    expect((await screen.findByTestId('page-editor')).dataset.readonly).toBe('false');

    fetch.mockRejectedValueOnce(new ApiError(503, 'Unavailable'));
    await client.refetchQueries({ queryKey: ['shared-page', 't1'] });
    await waitFor(() => expect(screen.getByTestId('page-editor').dataset.readonly).toBe('true'));

    await client.refetchQueries({ queryKey: ['shared-page', 't1'] });
    await waitFor(() => expect(screen.getByTestId('page-editor').dataset.readonly).toBe('false'));

    fetch.mockRejectedValueOnce(new ApiError(404, 'Not found'));
    await client.refetchQueries({ queryKey: ['shared-page', 't1'] });
    await waitFor(() => expect(screen.queryByTestId('page-editor')).toBeNull());
    expect(screen.queryByText('Manual')).toBeNull();
  });
});

describe('SharedPageView — own account', () => {
  function stubLocation() {
    const replace = vi.fn();
    vi.stubGlobal('location', { ...window.location, hash: '#sec', replace });
    return replace;
  }

  it.each(['view', 'edit'] as const)('opens a %s link in the account when the page grants access', async (mode) => {
    const replace = stubLocation();
    stubFetchByUrl({ '/api/share/t1': docPayload({}, { mode, ownAccess: { space: 'sp', pageId: 'root1' } }) });
    renderShare('/share/t1');

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/s/sp/p/root1?via=share#sec'));
    expect(screen.queryByTestId('markdown-body')).toBeNull();
    expect(screen.queryByTestId('page-editor')).toBeNull();
  });

  it('?as=guest keeps the guest view even with ownAccess', async () => {
    const replace = stubLocation();
    stubFetchByUrl({ '/api/share/t1': docPayload({}, { ownAccess: { space: 'sp', pageId: 'root1' } }) });
    renderShare('/share/t1?as=guest');

    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    expect(replace).not.toHaveBeenCalled();
  });

  it('without ownAccess the guest view stays and the location is untouched', async () => {
    const replace = stubLocation();
    stubFetchByUrl({ '/api/share/t1': docPayload({}) });
    renderShare('/share/t1');

    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    expect(replace).not.toHaveBeenCalled();
  });
});

describe('SharedPageView — viewer states', () => {
  const viewerBase = { id: 'u1', name: 'Ada Lovelace', isInstanceAdmin: false, canAdministerSpace: false, hasSpaceRole: false, pageRestricted: false };

  it('A: anonymous sees "Sign in" with a return-to back to the share URL, and no banner', async () => {
    stubFetchByUrl({ '/api/share/t1': docPayload({}) });
    renderShare('/share/t1');
    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    const link = screen.getByRole('link', { name: 'Sign in' });
    expect(link.getAttribute('href')).toBe(`/login?returnTo=${encodeURIComponent('/share/t1')}`);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('Space')).toBeTruthy(); // breadcrumb space name
  });

  it('B: signed in without a role sees the guest banner, request access and My Folio', async () => {
    stubFetchByUrl({ '/api/share/t1': docPayload({}, { viewer: viewerBase }) });
    renderShare('/share/t1');
    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    expect(screen.getByText('As a guest · View only')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain("You don't have a role in the “Space” space yet.");
    expect(screen.getByRole('button', { name: 'Request access' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'My Folio' }).getAttribute('href')).toBe('/');
    expect(screen.getByLabelText('Signed in as Ada Lovelace').textContent).toBe('AL');
  });

  it('B: a pending request shows the disabled "Access requested" state', async () => {
    stubFetchByUrl({ '/api/share/t1': docPayload({}, { viewer: { ...viewerBase, accessRequestPending: true } }) });
    renderShare('/share/t1');
    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    const button = screen.getByRole('button', { name: 'Access requested' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it('C: an instance admin who is not a member sees the Admin badge and "Add me to the space"', async () => {
    stubFetchByUrl({ '/api/share/t1': docPayload({}, { viewer: { ...viewerBase, isInstanceAdmin: true, canAdministerSpace: true } }) });
    renderShare('/share/t1');
    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    expect(screen.getByText('Admin')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('not a member of the “Space” space');
    expect(screen.getByRole('button', { name: 'Add me to the space' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Manage space' }).getAttribute('href')).toBe('/admin/access?tab=spaces');
    expect(screen.queryByRole('button', { name: 'Request access' })).toBeNull();
  });

  it('C: "Add me" goes through the audited access endpoint as a viewer self-grant and shows a per-row error', async () => {
    const fetchMock = stubFetchByUrl({
      '/api/share/t1': docPayload({}, { viewer: { ...viewerBase, isInstanceAdmin: true, canAdministerSpace: true } }),
      '/api/access/bulk': { applied: [], errors: [{ userId: 'u1', space: 'sp', error: 'nope' }] } as unknown as SharedPagePayload,
    });
    renderShare('/share/t1');
    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Add me to the space' }));
    await waitFor(() => expect(screen.getByText('Could not add you to the space. Try again.')).toBeTruthy());
    const call = fetchMock.mock.calls.find(([url]) => String(url) === '/api/access/bulk') as unknown as [string, RequestInit] | undefined;
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call![1].body))).toEqual({ changes: [{ userId: 'u1', space: 'sp', role: 'viewer' }], reason: 'share link' });
  });

  it('C is not offered to a space admin who already holds a role (it would rewrite that role): a restricted page asks its owner instead', async () => {
    stubFetchByUrl({
      '/api/share/t1': docPayload({}, { viewer: { ...viewerBase, canAdministerSpace: true, hasSpaceRole: true, pageRestricted: true } }),
    });
    renderShare('/share/t1');
    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Add me to the space' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Request access' })).toBeTruthy();
  });

  it('restricted page, instance admin: "Give myself access" posts the page self-grant and then opens the page in the account', async () => {
    const replace = vi.fn();
    vi.stubGlobal('location', { ...window.location, replace });
    const fetchMock = stubFetchByUrl({
      '/api/share/t1': docPayload({}, { viewer: { ...viewerBase, isInstanceAdmin: true, canAdministerSpace: true, pageRestricted: true } }),
      '/api/pages/root1/access/self-grant': { space: 'sp', pageId: 'root1' } as unknown as SharedPagePayload,
    });
    renderShare('/share/t1');
    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    expect(screen.getByRole('status').textContent).toContain('As a Folio admin you can give yourself access');
    expect(screen.queryByRole('button', { name: 'Add me to the space' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Request access' })).toBeNull();
    expect(screen.getByRole('link', { name: 'My Folio' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Give myself access' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/s/sp/p/root1'));
    const call = fetchMock.mock.calls.find(([url]) => String(url) === '/api/pages/root1/access/self-grant') as unknown as [string, RequestInit] | undefined;
    expect(call![1].method).toBe('POST');
  });

  it('restricted page, member without page access: "Request access" posts a PAGE request, and a pending one shows "Request sent"', async () => {
    const fetchMock = stubFetchByUrl({
      '/api/share/t1': docPayload({}, { viewer: { ...viewerBase, hasSpaceRole: true, pageRestricted: true } }),
      '/api/access-requests': { request: { id: 'r1' } } as unknown as SharedPagePayload,
    });
    renderShare('/share/t1');
    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    expect(screen.getByRole('status').textContent).toContain('Request access and its owner will get the request');
    expect(screen.queryByRole('button', { name: 'Give myself access' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Request sent' }) as HTMLButtonElement).disabled).toBe(true));
    const call = fetchMock.mock.calls.find(([url]) => String(url) === '/api/access-requests') as unknown as [string, RequestInit] | undefined;
    expect(JSON.parse(String(call![1].body))).toEqual({ space: 'sp', pageId: 'root1' });

    cleanup();
    stubFetchByUrl({ '/api/share/t1': docPayload({}, { viewer: { ...viewerBase, hasSpaceRole: true, pageRestricted: true, accessRequestPending: true } }) });
    renderShare('/share/t1');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Request sent' }) as HTMLButtonElement).disabled).toBe(true));
  });

  it('restricted page, no role in the space and not an admin: the space request (B) stays, with no page request', async () => {
    const fetchMock = stubFetchByUrl({
      '/api/share/t1': docPayload({}, { viewer: { ...viewerBase, pageRestricted: true } }),
      '/api/access-requests': { request: { id: 'r1' } } as unknown as SharedPagePayload,
    });
    renderShare('/share/t1');
    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    expect(screen.getByRole('status').textContent).toContain("You don't have a role in the “Space” space yet.");
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Access requested' })).toBeTruthy());
    const call = fetchMock.mock.calls.find(([url]) => String(url) === '/api/access-requests') as unknown as [string, RequestInit] | undefined;
    expect(JSON.parse(String(call![1].body))).toEqual({ space: 'sp' });
  });

  it('D: ?as=guest with own access shows the preview banner instead of redirecting', async () => {
    stubFetchByUrl({
      '/api/share/t1': docPayload({}, { viewer: viewerBase, ownAccess: { space: 'sp', pageId: 'root1' } }),
    });
    renderShare('/share/t1?as=guest');
    await waitFor(() => expect(screen.getByTestId('markdown-body')).toBeTruthy());
    expect(screen.getByRole('status').textContent).toContain('This is how a guest sees this page through this link.');
    expect(screen.getByRole('link', { name: 'Back to the page' }).getAttribute('href')).toBe('/s/sp/p/root1');
    expect(screen.getByRole('link', { name: 'Manage link' })).toBeTruthy();
  });
});
