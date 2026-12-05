// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EditorView } from '@codemirror/view';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { clearEmbedCache } from '../markdown/EmbedView';
import { link } from '../markdown/ofm/render';
import { clearPageLinksCache } from '../markdown/wikilinks';
import { PageEditor } from './index';

Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

const state = vi.hoisted(() => ({ session: null as unknown }));
vi.mock('./collab', () => ({
  useCollabSession: () => state.session,
  useConnectionStatus: () => 'connected',
  useSynced: () => true,
  usePeerCount: () => 0,
  useDocumentText: () => '',
}));
vi.mock('../emoji', () => ({ useEmojiFavorites: () => ({ favorites: [] }) }));

const source = '# Host\n\nBefore ![[picture.png|120x80]] after\n\n![[Other#Part]]\n\n`![[example.png]]`';
const pdf = link({ linkPath: 'report.pdf', targetPath: 'assets/report.pdf', targetPageId: 'PDF', kind: 'page', syntax: 'embed' });
const image = link({ linkPath: 'picture.png', targetPath: 'assets/picture.png', kind: 'asset', syntax: 'embed' });
const note = link({ linkPath: 'Other', targetPageId: 'OTHER', kind: 'page', syntax: 'embed', fragment: 'Part' });

function Location() {
  const location = useLocation();
  return <output>{location.pathname}{location.hash}</output>;
}

function openEditor(shareToken?: string, denied = false, markdown = source) {
  const doc = new Y.Doc();
  const ytext = doc.getText('content');
  ytext.insert(0, markdown);
  const awareness = new Awareness(doc);
  state.session = { doc, ytext, provider: { awareness }, undoManager: new Y.UndoManager(ytext), user: { name: 'Author', color: '#456789', colorLight: '#45678933' } };
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/pages/HOST/backlinks') return Response.json({ backlinks: [{ id: 'LINKING', space: 'eng', title: 'Document linking here' }] });
    if (url === '/api/pages/HOST/meta') return Response.json({ links: [image, note, pdf] });
    if (url === '/api/share/guest/links?page=HOST') return Response.json({ links: [image, pdf] });
    if (url === '/api/pages/OTHER/embed?depth=1&fragment=Part') {
      if (denied) return Response.json({ error: 'Access denied' }, { status: 403 });
      return Response.json({ id: 'OTHER', title: 'Other note', path: 'Other.md', space: 'eng', markdown: 'Embedded **body**' });
    }
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetch);
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <PageEditor pageId="HOST" pagePath="Host.md" space="eng" collabUrl="ws://localhost/collab" readOnly={false} shareToken={shareToken} />
        <Location />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { container, fetch, doc, ytext };
}

afterEach(() => {
  cleanup();
  (state.session as { doc: Y.Doc }).doc.destroy();
  vi.unstubAllGlobals();
  clearPageLinksCache();
  clearEmbedCache();
});

it('shows the inline image and the resolved note in the editable document and follows the source link', async () => {
  const { container, ytext } = openEditor();
  const editor = container.querySelector<HTMLElement>('.cm-content')!;
  await waitFor(() => expect(editor.querySelector('strong')?.textContent).toBe('body'));
  const img = editor.querySelector<HTMLImageElement>('img[alt="picture.png"]')!;
  expect(img.getAttribute('src')).toBe('/files/eng/assets/picture.png');
  expect([img.width, img.height]).toEqual([120, 80]);
  expect(editor.textContent).toContain('![[example.png]]');
  fireEvent.click(editor.querySelector('a.folio-embed__title')!);
  expect(container.querySelector('output')?.textContent).toBe('/s/eng/p/OTHER#part');
  expect(ytext.toString()).toBe(source);
  const view = EditorView.findFromDOM(editor)!;
  fireEvent.mouseDown(img, { button: 0 });
  expect(editor.textContent).toContain('![[picture.png|120x80]]');
  expect(editor.querySelector('img[alt="picture.png"]')).toBeNull();
  const pos = source.indexOf('120x80');
  act(() => view.dispatch({ changes: { from: pos, to: pos + 3, insert: '240' }, selection: { anchor: 0 } }));
  expect(ytext.toString()).toBe(source.replace('120x80', '240x80'));
});

it('loads shared images through the share and keeps note contents private', async () => {
  const { container, fetch } = openEditor('guest');
  await waitFor(() => expect(container.querySelector('img[alt="picture.png"]')?.getAttribute('src')).toBe('/files/eng/assets/picture.png?share=guest'));
  expect(fetch.mock.calls.map(([url]) => String(url)).filter(url => url.startsWith('/api/pages/'))).toEqual([]);
  expect(container.querySelector('.folio-embed--static')?.textContent).toBe('Other > Part');
});

it('displays the read-only renderer’s access response for a denied note', async () => {
  const { container, ytext } = openEditor(undefined, true);
  await waitFor(() => expect(container.querySelector('.folio-embed__note--problem')).not.toBeNull());
  expect(container.querySelector('a.folio-embed__title')).toBeNull();
  expect(ytext.toString()).toBe(source);
});

it('keeps the form and incoming page links available to the editor', async () => {
  const { container, fetch } = openEditor(undefined, false, '# Page\n\n::form{id=form1}');
  await waitFor(() => expect(fetch.mock.calls.map(([url]) => String(url))).toContain('/api/pages/form1'));
  expect(container.querySelector('.folio-form-embed-segment')).not.toBeNull();
  const backlink = container.querySelector('.folio-backlinks button');
  expect(backlink?.textContent).toBe('Document linking here');
  fireEvent.click(backlink!);
  expect(container.querySelector('output')?.textContent).toBe('/s/eng/p/LINKING');
});

it('copies a formatted code block without editing its source', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    const markdown = '# Page\n\n~~~js\nconst answer = 42;\n~~~';
    const { container, ytext } = openEditor(undefined, false, markdown);
    const button = container.querySelector<HTMLButtonElement>('.cm-content [data-code-copy]');
    expect(button).not.toBeNull();
    fireEvent.click(button!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('const answer = 42;'));
    expect(ytext.toString()).toBe(markdown);
  } finally {
    if (previous) Object.defineProperty(navigator, 'clipboard', previous);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it.each([[undefined, ''], ['guest', '?share=guest']])('links an embedded PDF by name in its access scope (%s)', async (share, suffix) => {
  const markdown = 'Read ![[report.pdf|Report]] here.';
  const { container, ytext } = openEditor(share, false, markdown);
  const editor = container.querySelector<HTMLElement>('.cm-content')!;
  await waitFor(() => expect(editor.querySelector('a')?.getAttribute('href')).toBe('/files/eng/assets/report.pdf' + suffix));
  expect(editor.querySelector('a')?.textContent).toBe('Report');
  const view = EditorView.findFromDOM(editor)!;
  act(() => view.dispatch({ selection: { anchor: markdown.indexOf('Report') } }));
  expect(editor.textContent).toContain('![[report.pdf|Report]]');
  expect(ytext.toString()).toBe(markdown);
});

it('typesets inline math in prose and lets the author edit the TeX', async () => {
  const markdown = 'Use $x^2$ here. Keep `$raw$` literal.\n\n![cost $raw$](example.png)';
  const { container, ytext } = openEditor(undefined, false, markdown);
  const editor = container.querySelector<HTMLElement>('.cm-content')!;
  const formula = () => editor.querySelector('.folio-math .katex');
  await waitFor(() => expect(formula()?.querySelector('annotation')?.textContent).toBe('x^2'));
  expect(editor.querySelectorAll('.folio-math')).toHaveLength(1);
  expect(ytext.toString()).toBe(markdown);
  fireEvent.mouseDown(formula()!, { button: 0 });
  expect(editor.textContent).toContain('$x^2$');
  const view = EditorView.findFromDOM(editor)!;
  const exponent = markdown.indexOf('2');
  act(() => view.dispatch({ changes: { from: exponent, to: exponent + 1, insert: '3' }, selection: { anchor: 0 } }));
  await waitFor(() => expect(formula()?.querySelector('annotation')?.textContent).toBe('x^3'));
  expect(ytext.toString()).toBe(markdown.replace('x^2', 'x^3'));
});

it('typesets single-line and multi-line display math and restores the selected formula for editing', async () => {
  const markdown = '# Equations\n\n$$x+y$$\n\n$$\nx^2 + y^2\n= z^2\n$$\n\n`$$literal$$`';
  const { container, ytext } = openEditor(undefined, false, markdown);
  const editor = container.querySelector<HTMLElement>('.cm-content')!;
  const formulas = () => Array.from(editor.querySelectorAll('div.folio-math-display .katex-display annotation'));
  await waitFor(() => expect(formulas().map(node => node.textContent)).toEqual(['x+y', 'x^2 + y^2\n= z^2']));
  expect(editor.textContent).toContain('$$literal$$');
  fireEvent.mouseDown(editor.querySelectorAll('.folio-math-display')[1], { button: 0 });
  expect(formulas()).toHaveLength(1);
  expect(editor.textContent).toContain('x^2 + y^2');
  const view = EditorView.findFromDOM(editor)!;
  const at = markdown.indexOf('z^2');
  act(() => view.dispatch({ changes: { from: at, to: at + 1, insert: 'c' }, selection: { anchor: 0 } }));
  await waitFor(() => expect(formulas().at(-1)?.textContent).toBe('x^2 + y^2\n= c^2'));
  expect(ytext.toString()).toBe(markdown.replace('z^2', 'c^2'));
});
