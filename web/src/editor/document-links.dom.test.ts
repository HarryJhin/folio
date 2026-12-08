// @vitest-environment jsdom
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { wikilinkContextFromLinks } from '../markdown/wikilinks';
import { link } from '../markdown/ofm/render';
import { markdownEditorExtensions } from './markdown-setup';
import { livePreview, livePreviewConfig } from './live-preview';

Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

const views: EditorView[] = [];

function mount(doc: string, shareToken?: string, offerWikilink = vi.fn()) {
  const navigate = vi.fn();
  const wikilinks = wikilinkContextFromLinks([
    link({ linkPath: 'Other', kind: 'page', syntax: 'wikilink', targetPageId: 'OTHER' }),
    link({ linkPath: 'Missing', kind: 'unresolved', syntax: 'wikilink' }),
    link({ linkPath: 'mapped.md', kind: 'page', syntax: 'md', mappedMarkdown: true, targetSpace: 'other', targetPageId: 'MAPPED' }),
    link({ linkPath: 'private.md', kind: 'unresolved', syntax: 'md', mappedMarkdown: true }),
  ]);
  const view = new EditorView({
    state: EditorState.create({
      doc, extensions: [
        markdownEditorExtensions(), livePreview,
        livePreviewConfig(true, { pageId: 'HOST', pagePath: 'notes/one.md', space: 'eng', navigate, wikilinks, shareToken, offerWikilink }),
      ],
    }), parent: document.body,
  });
  views.push(view);
  return { view, navigate };
}

afterEach(() => {
  views.splice(0).forEach(view => view.destroy());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('follows a relative page link and a mapped page link in the same app', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ id: 'TWO', space: 'eng' }));
  vi.stubGlobal('fetch', fetch);
  const { view, navigate } = mount('Read [this](../two.md#summary), [mapped](mapped.md#part), [private](private.md).');
  const anchors = view.contentDOM.querySelectorAll<HTMLAnchorElement>('a.cm-md-link');
  expect(anchors).toHaveLength(2);
  anchors[1].click();
  expect(navigate).toHaveBeenCalledWith('/s/other/p/MAPPED#part');
  anchors[0].click();
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('/s/eng/p/TWO#summary'));
  expect(fetch).toHaveBeenCalledWith('/api/resolve?space=eng&path=two.md');
});

it('lets a guest follow external links and keeps internal resolution inside the share', () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const { view, navigate } = mount('[page](two.md) and https://example.com/ and [unsafe](javascript:void(0))', 'guest');
  const [local, external] = view.contentDOM.querySelectorAll<HTMLAnchorElement>('a.cm-md-link');
  expect(external?.href).toBe('https://example.com/');
  expect(external?.target).toBe('_blank');
  expect(external?.rel).toContain('noopener');
  expect(view.contentDOM.querySelectorAll('a.cm-md-link')).toHaveLength(2);
  local.click();
  expect(fetch).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
  expect(view.dom.querySelector('[role="status"]')?.textContent).toContain("isn't available via this link");
});

it('keeps selecting or editing a link label from activating the link', () => {
  const { view, navigate } = mount('[words](mapped.md)');
  view.dispatch({ selection: { anchor: 1, head: 6 } });
  const anchor = view.contentDOM.querySelector<HTMLAnchorElement>('a.cm-md-link')!;
  anchor.click();
  expect(navigate).not.toHaveBeenCalled();
  view.dispatch({ changes: { from: 1, to: 6, insert: 'new' } });
  expect(view.state.doc.toString()).toBe('[new](mapped.md)');
});

it('opens wiki page links, searches for a tag, and offers to create a missing note', () => {
  const offerWikilink = vi.fn();
  const { view, navigate } = mount('Read [[Other|the note]] [[Missing]] #check', undefined, offerWikilink);
  const search = vi.fn();
  window.addEventListener('folio:search-request', search, { once: true });
  view.contentDOM.querySelector<HTMLAnchorElement>('a.cm-md-wikilink')!.click();
  expect(navigate).toHaveBeenCalledWith('/s/eng/p/OTHER');
  view.contentDOM.querySelector<HTMLAnchorElement>('a[data-wikilink="Missing"]')!.click();
  expect(offerWikilink).toHaveBeenCalledWith('Missing');
  view.contentDOM.querySelector<HTMLAnchorElement>('a.cm-md-tag')!.click();
  expect(search.mock.calls[0][0].detail.query).toBe('tag:check');
});

it('resolves full, collapsed and shortcut references and updates them when their definition changes', () => {
  const { view } = mount([
    'Read [full][rEf], [Ref][] and [REF]. Keep [missing] as written.',
    '',
    '[ref]: <https://example.com/one> "More information"',
    '[ref]: https://example.com/duplicate',
  ].join('\n'));
  const anchors = () => Array.from(view.contentDOM.querySelectorAll<HTMLAnchorElement>('a.cm-md-link'))
    .filter(anchor => ['full', 'Ref', 'REF'].includes(anchor.textContent ?? ''));
  expect(anchors().map(anchor => anchor.href)).toEqual(Array(3).fill('https://example.com/one'));
  expect(view.contentDOM.textContent).toContain('[missing]');
  const start = view.state.doc.toString().indexOf('/one');
  view.dispatch({ changes: { from: start, to: start + 4, insert: '/two' } });
  expect(anchors().map(anchor => anchor.href)).toEqual(Array(3).fill('https://example.com/two'));
});

it('applies the shared document link policy to referenced destinations', () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const { view, navigate } = mount('[internal][id] and [blocked][unsafe]\n\n[id]: target.md\n[unsafe]: javascript:alert(1)', 'guest');
  const links = Array.from(view.contentDOM.querySelectorAll<HTMLAnchorElement>('a.cm-md-link'));
  const internal = links.find(anchor => anchor.textContent === 'internal');
  expect(internal?.getAttribute('data-folio-link')).toBeTruthy();
  expect(links.some(anchor => anchor.textContent === 'blocked')).toBe(false);
  internal!.click();
  expect(fetch).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
});

it('renders brackets inside an inline link label and follows its destination', () => {
  const { view, navigate } = mount('See [[x]](mapped.md#section) and [[docs]](https://example.com/a_(b) "Guide").');
  const [page, external] = view.contentDOM.querySelectorAll<HTMLAnchorElement>('a.cm-md-link');
  expect(page?.textContent).toBe('[x]');
  expect(external?.textContent).toBe('[docs]');
  expect(external?.href).toBe('https://example.com/a_(b)');
  expect(view.contentDOM.querySelector('.cm-line')?.textContent).toBe('See [x] and [docs].');
  expect(page.getAttribute('tabindex')).toBe('0');
  page.focus();
  expect(document.activeElement).toBe(page);
  page.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  expect(navigate).toHaveBeenCalledWith('/s/other/p/MAPPED#section');
});

it('honors an inner reference definition before interpreting the outer brackets as a link', () => {
  const { view } = mount('[[x]](outer.md)\n\n[x]: https://example.com/inner');
  const line = view.contentDOM.querySelector('.cm-line');
  const link = line?.querySelector<HTMLAnchorElement>('a.cm-md-link');
  expect(link?.textContent).toBe('x');
  expect(link?.href).toBe('https://example.com/inner');
  expect(line?.textContent).toBe('[x](outer.md)');
});

it('keeps a shared edit-mode table link active without starting a cell edit', () => {
  const doc = 'Intro\n\n| Resources |\n| --- |\n| [Guide](mapped.md#part) |\n| [Website](https://example.com/) |\n| [[Other\\|More]] |\n| [Reference][target] |\n\n[target]: mapped.md#ref';
  const { view, navigate } = mount(doc, 'guest');
  const link = view.contentDOM.querySelector<HTMLAnchorElement>('td a[href]');
  expect(link?.getAttribute('href')).toBe('/share/guest/p/MAPPED#part');
  link!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  expect(view.contentDOM.querySelector('.cm-md-cellinput')).toBeNull();
  link!.click();
  expect(navigate).toHaveBeenCalledWith('/share/guest/p/MAPPED#part');
  expect(view.contentDOM.querySelector('a[href="https://example.com/"]')?.getAttribute('rel')).toContain('noopener');
  expect(view.contentDOM.querySelector('td a[href="/share/guest/p/OTHER"]')?.textContent).toBe('More');
  const reference = () => view.contentDOM.querySelector<HTMLAnchorElement>('td a[href$="#ref"]');
  expect(reference()?.getAttribute('href')).toBe('/share/guest/p/MAPPED#ref');
  const start = view.state.doc.toString().lastIndexOf('mapped.md#ref');
  view.dispatch({ changes: { from: start, to: start + 'mapped.md#ref'.length, insert: 'https://example.com/new#ref' } });
  expect(reference()?.getAttribute('href')).toBe('https://example.com/new#ref');
  const wikiCell = view.contentDOM.querySelector('td a[href="/share/guest/p/OTHER"]')!.closest('td')!;
  wikiCell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  expect(wikiCell.querySelector<HTMLTextAreaElement>('.cm-md-cellinput')?.value).toBe('[[Other|More]]');
  expect(view.state.doc.toString()).toContain('[[Other\\|More]]');
});

it('scrolls to a heading or block in the shared document from a table link', () => {
  const doc = [
    'Intro', '', '| Links |', '| --- |', '| [[#Section]] |', '| [[#^sample]] |', '| [Go](#section) |',
    '', '## Section', '', 'Target paragraph ^sample',
  ].join('\n');
  const { view, navigate } = mount(doc, 'guest');
  const links = view.contentDOM.querySelectorAll<HTMLAnchorElement>('td a[href]');
  expect(Array.from(links, anchor => anchor.getAttribute('href'))).toEqual(['#section', '#^sample', '#section']);
  const scroll = vi.spyOn(EditorView, 'scrollIntoView');
  const offsets = [doc.indexOf('## Section'), doc.indexOf('Target paragraph'), doc.indexOf('## Section')];
  for (const [i, link] of links.entries()) {
    for (const event of [
      new MouseEvent('click', { bubbles: true, cancelable: true }),
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    ]) {
      scroll.mockClear();
      link.dispatchEvent(event);
      expect(scroll).toHaveBeenCalledWith(offsets[i], { y: 'start', yMargin: 24 });
      expect(event.defaultPrevented).toBe(true);
    }
  }
  expect(navigate).not.toHaveBeenCalled();
});
