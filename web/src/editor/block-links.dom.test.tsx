// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://folio.example/" }
/**
 * Links in the blocks the editor draws read-only (HTML, details, MDX, page tree) open as links in the text do. The rest of the
 * block still reveals its source.
 */
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { useEffect, useRef } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { link } from '../markdown/ofm/render';
import { clearPageLinksCache } from '../markdown/wikilinks';
import { livePreview, livePreviewConfig } from './live-preview';
import { markdownEditorExtensions } from './markdown-setup';
import { useMarkdownPortals } from './markdown-widget';

Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

let view: EditorView;
const offerWikilink = vi.fn();

function Editor({ doc, pagePath, shareToken }: { doc: string; pagePath: string; shareToken?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const { pathname, search, hash } = useLocation();
  const { mountMarkdown, portals } = useMarkdownPortals('eng', pagePath, 'HOST', shareToken);
  useEffect(() => {
    const context = { pageId: 'HOST', pagePath, space: 'eng', navigate, mountMarkdown, shareToken, offerWikilink };
    view = new EditorView({
      state: EditorState.create({ doc, extensions: [markdownEditorExtensions(), livePreview, livePreviewConfig(true, context)] }),
      parent: host.current!,
    });
    return () => view.destroy();
  }, []);
  return <><div ref={host} /><output>{pathname + search + hash}</output>{portals}</>;
}

async function mount(block: string, { pagePath = 'notes/one.md', shareToken }: { pagePath?: string; shareToken?: string } = {}) {
  const doc = `Intro\n\n${block}\n\n## Section\n\nEnd`;
  const page = render(<MemoryRouter initialEntries={['/start']}><Editor doc={doc} pagePath={pagePath} shareToken={shareToken} /></MemoryRouter>);
  // The answers to the requests draw the block again.
  await act(async () => { await new Promise(resolve => setTimeout(resolve)); });
  const anchor = (text: string) => waitFor(() => {
    const found = Array.from(view.contentDOM.querySelectorAll<HTMLAnchorElement>('a[href]')).find(a => a.textContent?.trim() === text);
    expect(found, text).toBeDefined();
    return found!;
  });
  const open = async (text: string) => {
    const target = await anchor(text);
    const block = target.closest('.cm-md-block')!;
    await act(async () => {
      target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      target.click();
    });
    expect(block.isConnected, 'the block was not turned into its source').toBe(true);
  };
  return { anchor, open, where: () => page.container.querySelector('output')!.textContent };
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  window.history.replaceState(null, '', '/s/eng/p/HOST');
  const links = [
    link({ linkPath: 'Other', kind: 'page', syntax: 'wikilink', targetPageId: 'OTHER' }),
    link({ linkPath: 'Other', kind: 'page', syntax: 'embed', targetPageId: 'OTHER' }),
    link({ linkPath: 'Missing', kind: 'unresolved', syntax: 'wikilink' }),
    link({ linkPath: '../two.md', kind: 'page', syntax: 'html', targetPageId: 'TWO' }),
  ];
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = String(input);
    if (url.startsWith('/api/resolve')) return Response.json({ id: 'TWO', space: 'eng' });
    if (url.includes('/embed')) return Response.json({ id: 'OTHER', space: 'ops', path: 'far/other.md', title: 'Other', markdown: '[Deep](deep.md)' });
    if (url.includes('/subtree')) return Response.json({ children: [{ id: 'CHILD', space: 'eng', path: 'c.md', title: 'Child', children: [] }] });
    if (url.endsWith('/meta') || url.includes('/links')) return Response.json({ links });
    return new Response('{}', { status: 404 });
  }));
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
  cleanup();
  clearPageLinksCache();
  offerWikilink.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ['an HTML table', '<table><tr><td><a href="../two.md#summary">Two</a></td></tr></table>', undefined],
  ['a details block', '<details open><summary>More</summary>\n\n[Two](../two.md#summary)\n\n</details>', undefined],
  ['an MDX component', '<Aside>\n[Two](../two.md#summary)\n</Aside>', 'notes/one.mdx'],
])('opens a page link of %s in the app', async (_name, block, pagePath) => {
  const { open, where } = await mount(block, { pagePath });
  await open('Two');
  await waitFor(() => expect(where()).toBe('/s/eng/p/TWO#summary'));
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith('/api/resolve'))).toHaveLength(1);
});

it('opens a page of the page tree in the app', async () => {
  const { open, where } = await mount('::pagetree{depth=1}');
  await open('Child');
  expect(where()).toBe('/s/eng/p/CHILD');
});

it('opens the address of a page in the app, with the row it names', async () => {
  const { open, where } = await mount('<p><a href="https://folio.example/s/eng/p/TABLE?row=r1">Row</a></p>');
  await open('Row');
  expect(where()).toBe('/s/eng/p/TABLE?row=r1');
});

it('opens an external link of an HTML block in a new tab and scrolls to a heading of the page', async () => {
  const { open, where } = await mount('<p><a href="https://example.com/">Out</a> <a href="#section">Down</a></p>');
  const opened: HTMLAnchorElement[] = [];
  const click = HTMLAnchorElement.prototype.click;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    if (this.isConnected) click.call(this);
    else opened.push(this);
  });
  await open('Out');
  expect(opened.map(a => [a.href, a.target])).toEqual([['https://example.com/', '_blank']]);
  const scroll = vi.spyOn(EditorView, 'scrollIntoView');
  await open('Down');
  expect(scroll).toHaveBeenCalledWith(view.state.doc.toString().indexOf('## Section'), { y: 'start', yMargin: 24 });
  expect(where()).toBe('/start');
});

it('resolves the wikilinks of a details block and offers to create a missing page', async () => {
  const { open, where } = await mount('<details open><summary>More</summary>\n\n[[Other|Read on]] or [[Missing]]\n\n</details>');
  await open('Missing');
  expect(offerWikilink).toHaveBeenCalledExactlyOnceWith('Missing');
  await open('Read on');
  expect(where()).toBe('/s/eng/p/OTHER');
});

it.each([
  ['a details block', '<details open><summary>More</summary>\n\n[Two][t]\n\n</details>', undefined],
  ['an MDX component', '<Aside>\n[Two][t]\n</Aside>', 'notes/one.mdx'],
])('opens a reference link of %s whose definition is outside it', async (_name, block, pagePath) => {
  const { open, where } = await mount(block + '\n\n[t]: ../two.md', { pagePath });
  await open('Two');
  await waitFor(() => expect(where()).toBe('/s/eng/p/TWO'));
});

it('goes from a footnote mark of a details block to its note and back', async () => {
  const { open, where } = await mount('<details open><summary>More</summary>\n\nText[^n]\n\n[^n]: The note\n\n</details>');
  const followed = vi.spyOn(HTMLAnchorElement.prototype, 'click');
  const reached: string[] = [];
  Element.prototype.scrollIntoView = function () { reached.push(this.textContent!.trim()); };
  try {
    await open('1');
    await open('↩');
  } finally {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  }
  expect(reached).toEqual([expect.stringContaining('The note'), '1']);
  expect(followed.mock.contexts.filter(anchor => !(anchor as HTMLAnchorElement).isConnected)).toEqual([]);
  expect(where()).toBe('/start');
});

it('opens the source of a cut component from a footnote mark: its note is in the part that is not shown', async () => {
  const { anchor } = await mount('<Aside>\n\nText[^n]\n\n[^n]: The note\n\n</Aside>', { pagePath: 'notes/one.mdx' });
  const mark = await anchor('1');
  mark.closest('.cm-md-mdxblock')!.classList.add('cm-md-mdxblock--clipped');
  await act(async () => { mark.click(); });
  expect(view.contentDOM.textContent).toContain('[^n]: The note');
});

it.each([
  ['before the block', '[t]: https://example.com/first\n\n<details open><summary>More</summary>\n\n[Two][t]\n\n[t]: https://example.com/second\n\n</details>', undefined, ''],
  ['in the block', '<Aside>\n[t]: https://example.com/first "Title"\n\n[Two][t]\n\n</Aside>\n\n[t]: https://example.com/second', 'notes/one.mdx', 'Title'],
])('reads the first of two definitions with one name, as Reading does: %s', async (_where, doc, pagePath, title) => {
  const { anchor } = await mount(doc, { pagePath });
  const two = await anchor('Two');
  expect([two.href, two.title]).toEqual(['https://example.com/first', title]);
});

it('opens a link of a note drawn inside a details block by the space and path of that note', async () => {
  const { open, where } = await mount('<details open><summary>More</summary>\n\n![[Other]]\n\n</details>');
  await open('Deep');
  await waitFor(() => expect(where()).toBe('/s/eng/p/TWO'));
  expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter(url => url.startsWith('/api/resolve'))).toEqual(['/api/resolve?space=ops&path=far%2Fdeep.md']);
});

it('keeps Enter on a link of a note drawn inside an MDX component from typing a new line', async () => {
  const { anchor } = await mount('<Aside>\n\n![[Other]]\n\n</Aside>', { pagePath: 'notes/one.mdx' });
  const before = view.state.doc.toString();
  const target = await anchor('Deep');
  await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  expect(view.state.doc.toString()).toBe(before);
});

it('draws a changed details body in place of the old one and keeps the block open', async () => {
  const { anchor } = await mount('<details><summary>More</summary>\n\n[Two](../two.md)\n\n</details>');
  const block = view.contentDOM.querySelector('.cm-md-details')!;
  block.querySelector<HTMLElement>('.cm-md-details__chevron')!.click();
  const from = view.state.doc.toString().indexOf('Two]');
  await act(async () => { view.dispatch({ changes: { from, to: from + 3, insert: 'New' } }); });
  expect((await anchor('New')).closest('.cm-md-details')).toBe(block);
  expect(block.classList.contains('cm-md-details--open')).toBe(true);
  expect(block.querySelector('.cm-md-details__body')!.textContent!.trim()).toBe('New');
});

it('asks for no page tree on an edit share link', async () => {
  await mount('<details open><summary>More</summary>\n\n::pagetree\n\n</details>', { shareToken: 'guest' });
  expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter(url => url.includes('/subtree'))).toEqual([]);
});

it('keeps a link and a picture of an HTML block inside the share', async () => {
  const { open, where } = await mount('<p><img src="shot.png"> <a href="../two.md">Two</a></p>', { shareToken: 'guest' });
  await open('Two');
  expect(where()).toMatch(/^\/share\/guest\b.*TWO/);
  expect(view.contentDOM.querySelector('img')!.getAttribute('src')).toContain('share=guest');
  expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter(url => url.startsWith('/api/resolve'))).toEqual([]);
});

it('reveals the source on a click beside the link', async () => {
  const { anchor } = await mount('<p>Plain <a href="../two.md">Two</a></p>');
  const block = (await anchor('Two')).closest('p')!;
  await act(async () => { block.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); });
  expect(view.contentDOM.textContent).toContain('<a href="../two.md">');
});

it('saves the open table cell before a link of a block leaves the page', async () => {
  const { open, where } = await mount('| A |\n| --- |\n| one |\n\n<p><a href="https://folio.example/s/eng/p/TWO">Two</a></p>');
  view.contentDOM.querySelector('td')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  view.contentDOM.querySelector<HTMLTextAreaElement>('.cm-md-cellinput')!.value = 'draft';
  await open('Two');
  expect(where()).toBe('/s/eng/p/TWO');
  expect(view.state.doc.toString()).toContain('draft');
});
