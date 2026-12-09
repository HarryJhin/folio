// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://folio.example/" }
import { markdownLanguage } from '@codemirror/lang-markdown';
import { Compartment, EditorState, Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { wikilinkContextFromLinks } from '../markdown/wikilinks';
import { link } from '../markdown/ofm/render';
import { markdownEditorExtensions } from './markdown-setup';
import { livePreview, livePreviewConfig } from './live-preview';
import { openFieldLinkPopover } from './link-popover';
import { documentReferenceDefinitions } from './reference-links';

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

function press(target: Element, init: MouseEventInit = {}) {
  return target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, ...init }));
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

it('opens table links in the signed-in editor without starting a cell edit', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ id: 'TWO', space: 'eng' }));
  vi.stubGlobal('fetch', fetch);
  const doc = 'Intro\n\n| Resources |\n| --- |\n| [Guide](mapped.md#part) |\n| ==Read== [Two](../two.md#summary) |\n| https://example.com/ |\n| [[Other\\|More]] |\n| [Reference][target] |\n\n[target]: mapped.md#ref';
  const { view, navigate } = mount(doc);
  const open = (text: string) => {
    const anchor = Array.from(view.contentDOM.querySelectorAll<HTMLAnchorElement>('td a[href]')).find(a => a.textContent === text);
    expect(anchor, text).toBeDefined();
    anchor!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(view.contentDOM.querySelector('.cm-md-cellinput')).toBeNull();
    anchor!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return anchor!;
  };
  open('Guide');
  expect(navigate).toHaveBeenLastCalledWith('/s/other/p/MAPPED#part');
  open('More');
  expect(navigate).toHaveBeenLastCalledWith('/s/eng/p/OTHER');
  open('Reference');
  expect(navigate).toHaveBeenLastCalledWith('/s/other/p/MAPPED#ref');
  const relative = open('Two');
  await waitFor(() => expect(navigate).toHaveBeenLastCalledWith('/s/eng/p/TWO#summary'));
  expect(fetch).toHaveBeenCalledWith('/api/resolve?space=eng&path=two.md');
  expect(relative.closest('td')!.querySelector('.cm-md-mark')?.textContent).toBe('Read');
  const opened: HTMLAnchorElement[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { opened.push(this); });
  open('https://example.com/');
  expect(opened.map(a => [a.href, a.target])).toEqual([['https://example.com/', '_blank']]);
  expect(opened[0].rel).toContain('noopener');
  expect(view.state.doc.toString()).toBe(doc);
});

it.each([
  ['[Copied](ADDRESS#part)', '/s/eng/p/COPIED#part'],
  ['[Row](ADDRESS?row=r1#a\\_b)', '/s/eng/p/COPIED?row=r1#a_b'],
  ['"ADDRESS"', '/s/eng/p/COPIED'],
  ['ADDRESS; next', '/s/eng/p/COPIED'],
  ['<ADDRESS>', '/s/eng/p/COPIED'],
])('opens a page address in a table and in the text inside the app without asking for the page title: %s', (source, path) => {
  const fetch = vi.fn(() => new Promise(() => {}));
  vi.stubGlobal('fetch', fetch);
  const address = window.location.origin + '/s/eng/p/COPIED';
  for (const doc of ['Intro\n\n| A |\n| --- |\n| SOURCE |', 'Intro SOURCE']) {
    const { view, navigate } = mount(doc.replace('SOURCE', source.replace('ADDRESS', address)));
    const anchor = view.contentDOM.querySelector<HTMLAnchorElement>('a[href]')!;
    anchor.click();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(path);
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('extends the cell selection when a table link is shift-clicked', () => {
  const { view, navigate } = mount('Intro\n\n| A | B |\n| --- | --- |\n| one | [Guide](mapped.md) |');
  const [first, second] = view.contentDOM.querySelectorAll('td');
  first.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  const anchor = second.querySelector('a[href]')!;
  anchor.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, shiftKey: true }));
  const click = new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true });
  anchor.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
  expect(navigate).not.toHaveBeenCalled();
  expect(view.contentDOM.querySelectorAll('td[data-selected="true"]')).toHaveLength(2);
});

it('saves the open cell before a table link leaves the page', () => {
  const { view, navigate } = mount('Intro\n\n| A | B |\n| --- | --- |\n| one | [Guide](mapped.md) |');
  const saved: string[] = [];
  navigate.mockImplementation(() => saved.push(view.state.doc.toString()));
  view.contentDOM.querySelector('td')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  view.contentDOM.querySelector<HTMLTextAreaElement>('.cm-md-cellinput')!.value = 'draft';
  const anchor = view.contentDOM.querySelector<HTMLAnchorElement>('td a[href]')!;
  // A press left to the browser blurs the open cell: the grid is rebuilt and the link is gone before its click.
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  anchor.dispatchEvent(press);
  expect(press.defaultPrevented).toBe(true);
  anchor.click();
  expect(navigate).toHaveBeenCalledExactlyOnceWith('/s/other/p/MAPPED');
  expect(saved[0]).toContain('draft');
});

it('saves a cell open in another table before a table link leaves the page', () => {
  const { view, navigate } = mount('Intro\n\n| A |\n| --- |\n| one |\n\nMiddle\n\n| B |\n| --- |\n| [Guide](mapped.md) |');
  const saved: string[] = [];
  navigate.mockImplementation(() => saved.push(view.state.doc.toString()));
  press(view.contentDOM.querySelector('td')!);
  view.contentDOM.querySelector<HTMLTextAreaElement>('.cm-md-cellinput')!.value = 'draft';
  const anchor = view.contentDOM.querySelector<HTMLAnchorElement>('td a[href]')!;
  press(anchor);
  anchor.click();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toContain('draft');
});

it('saves the open cell when its link popover has the focus', () => {
  const { view, navigate } = mount('Intro\n\n| A | B |\n| --- | --- |\n| one | [Guide](mapped.md) |');
  const saved: string[] = [];
  navigate.mockImplementation(() => saved.push(view.state.doc.toString()));
  press(view.contentDOM.querySelector('td')!);
  const field = view.contentDOM.querySelector<HTMLTextAreaElement>('.cm-md-cellinput')!;
  field.value = 'draft';
  openFieldLinkPopover(field, { from: 5, to: 5 }, { space: '', pagePath: 'notes/one.md' }, { label: '' });
  expect(document.activeElement?.className).toBe('folio-link-pop__input');
  const anchor = view.contentDOM.querySelector<HTMLAnchorElement>('td a[href]')!;
  press(anchor);
  anchor.click();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toContain('draft');
});

it('clears the cell selection when a table link is pressed', () => {
  const { view } = mount('Intro\n\n| A | B |\n| --- | --- |\n| one | two |\n| three | [Guide](mapped.md) |');
  const cells = view.contentDOM.querySelectorAll('td');
  press(cells[0]);
  press(cells[1], { shiftKey: true });
  expect(view.contentDOM.querySelectorAll('td[data-selected="true"]')).toHaveLength(2);
  press(cells[3].querySelector('a[href]')!);
  expect(view.contentDOM.querySelectorAll('td[data-selected="true"]')).toHaveLength(0);
});

it.each([
  '[Guide](mapped.md) and [[Other|More]]',
  '**[[Other]]** *[[Other]]* ==[[Other|label]]== ~~[[Other]]~~',
  '[Reference][g] **[Reference][g]** [g] [missing]',
  'https://example.com/wiki/Foo_(bar) end',
  '[Foo](https://example.com/a_(b)_c) [Foo](<https://example.com/a b>)',
  "https://example.com/it's www.example.com me@example.com <https://example.com/x>",
  '![shot](img.png)',
  '![[img.png]]',
  'a\\_b \\[no](mapped.md) [a\\_b](mapped.md) [[Other]]',
  '`[code](mapped.md)` [x](javascript:alert(1))',
  '# [Guide](mapped.md)',
  'x[^1] [Guide][g]',
  '[see [g]] [g]{note}',
  '[[g]](mapped.md)',
  'https://example.com/x[[Other]]',
  '[p|q] [Pipe][p|q]',
])('links the same parts of a table cell as of the text: %s', (source) => {
  const tail = '\n\n[^1]: https://example.com/source\n[g]: mapped.md#ref\n[p\\|q]: mapped.md#pipe';
  // The text shows the backslash of an escape, a cell does not.
  const links = (root: ParentNode) => Array.from(root.querySelectorAll('a[href]'), a => [a.textContent!.replaceAll('\\', ''), a.getAttribute('href')])
    .filter(([label]) => label !== '^1');
  const text = mount(`Intro ${source.replaceAll('p|q', 'p\\|q')}${tail}`).view;
  const table = mount(`Intro\n\n| A |\n| --- |\n| ${source.replaceAll('|', '\\|')} |${tail}`).view;
  expect(links(table.contentDOM.querySelector('td')!)).toEqual(links(text.contentDOM.querySelector('.cm-line')!));
});

it('draws a table cell with links as it draws one without a page to open them from', () => {
  const doc = 'Intro\n\n| A |\n| --- |\n| ==m=={.green} [Guide](mapped.md) [[Other\\|More]] [Reference][g] a\\_b |\n\n[g]: mapped.md';
  const { view } = mount(doc);
  const plain = new EditorView({ state: EditorState.create({ doc, extensions: [markdownEditorExtensions(), livePreview, livePreviewConfig(true, { pageId: 'HOST', pagePath: 'notes/one.md', space: 'eng' })] }), parent: document.body });
  try {
    const cell = (editor: EditorView) => editor.contentDOM.querySelector('td .cm-md-cell-text')!;
    expect(cell(view).querySelectorAll('a[href]')).toHaveLength(3);
    expect(cell(view).textContent).toBe(cell(plain).textContent);
    expect(cell(view).querySelector('.cm-md-mark--green')?.textContent).toBe('m');
  } finally {
    plain.destroy();
  }
});

it.each([
  ['See [Guide](mapped.md). End', undefined, 'See Guide.'],
  ['See [Guide](mapped.md). End', 'guest', 'See Guide.'],
  ['See [Foo](https://example.com/a_(b)_c). End', undefined, 'See Foo.'],
  ['See [[Other|More]]. End', 'guest', 'See More.'],
  ['See **[[Other]]** and [[Other|More]]. End', 'guest', 'See Other and More.'],
  ['See [Guide][g]. End', 'guest', 'See Guide.'],
  ['See [g]. End', 'guest', 'See g.'],
  ['See [secret](private.md) [[Nowhere|x]]. End', 'guest', 'See secret x.'],
  ['[ ] a [[Other#Part]] and [[Other|*x*]]. End', 'guest', 'a Other > Part and *x*.'],
  ['<https://example.com/> and **[[Other|More]] b**. End', 'guest', 'https://example.com/ and More b.'],
  ['See [[Other|More]], [[Nowhere|x]] and [ref][g]. End', 'guest', 'See More, x and ref.'],
  ['A \\* b \\_ [Guide](mapped.md) tail. End', 'guest', 'A * b _ Guide tail.'],
  ['a\\_b \\- [[Other|More]] tail. End', 'guest', 'a_b - More tail.'],
  ['a\\_b [Guide](mapped.md) c\\_d. End', undefined, 'a_b Guide c_d.'],
  ['`\\.md` and [Guide](mapped.md) tail. End', 'guest', '\\.md and Guide tail.'],
  [':status[in\\_progress]{color=green} [Guide](mapped.md) tail. End', 'guest', 'in_progress Guide tail.'],
  [':status[a\\]b]{color=green} [Guide](mapped.md) tail. End', 'guest', 'a]b Guide tail.'],
  ['$p\\,q$ [Guide](mapped.md) tail. End', 'guest', '$p\\,q$ Guide tail.'],
  ['A &amp; ``x`y`` [Guide](mapped.md) tail. End', 'guest', 'A & x`y Guide tail.'],
  ['a a [a](https://example.com/a) a a [a](https://example.com/a) a. End', 'guest', 'a a a a a a a.'],
  ['[Guide](mapped.md) `a\\*b` \\. `C:\\\\x` tail. End', 'guest', 'Guide a\\*b . C:\\\\x tail.'],
])('puts the caret where the text after a table link was clicked: %s (share token: %s)', (source, shareToken, before) => {
  const { view } = mount(`Intro\n\n| A |\n| --- |\n| ${source.replaceAll('|', '\\|')} |\n\n[g]: mapped.md`, shareToken);
  const label = view.contentDOM.querySelector<HTMLElement>('td .cm-md-cell-text')!;
  expect(label.textContent).toBe(before + ' End');
  const clicked = (offset: number) => {
    const range = document.createRange();
    range.setStart(label.lastChild!, offset - (label.textContent!.length - label.lastChild!.textContent!.length));
    Object.assign(document, { caretRangeFromPoint: () => range });
    try {
      press(label);
    } finally {
      Reflect.deleteProperty(document, 'caretRangeFromPoint');
    }
    return view.contentDOM.querySelector<HTMLTextAreaElement>('.cm-md-cellinput')!;
  };
  const field = clicked(before.length);
  expect(field.value.slice(field.selectionStart)).toBe(' End');
});

const topics = (count: number) => Array.from({ length: count }, (_, i) => `[[Topic ${i + 1}]]`).join(', ');

it.each([
  ['between many links', topics(40).replace('[[Topic 33]]', '¦[[Topic 33]]'), 'Topic 32, '],
  ['between two of many entities', '[[Other|More]] ' + '&amp; '.repeat(150) + '¦' + '&amp; '.repeat(150) + 'end', 'More ' + '& '.repeat(150)],
  ['between two of many escapes', '[[Other|More]] ' + '\\_'.repeat(20) + '¦' + '\\_'.repeat(20) + ' end', 'More ' + '_'.repeat(20)],
  ['in text that an address repeats', '[x](https://example.com/one-two-three) one¦-*two*', 'x one'],
  ['in text before many addresses that repeat it', 'one¦-*two* ' + '[x](https://example.com/one-two) '.repeat(20) + 'end', 'one'],
  ['in the label of a reference nobody can open', '[[Other|More]] and [secret ¦plan] end', 'More and secret '],
  ['in such a label that an address repeats', '[x](https://example.com/top-secret-plan) and [secret-¦plan] end', 'x and secret-'],
  ['right before a link and not in it', 'See ¦[[Other]], end', 'See '],
  ['right after a link and not in it', 'See [[Nowhere]]¦, end', 'See Nowhere'],
  ['right after a link of which the open cell shows only the label, as in the app', 'See [Guide¦](mapped.md) tail', 'See Guide'],
])('finds the caret %s on an edit share link', (_where, marked, before) => {
  const source = marked.replace('¦', '');
  const { view } = mount(`Intro\n\n| A |\n| --- |\n| ${source.replaceAll('|', '\\|')} |\n\n[secret plan]: private.md\n[secret-plan]: private.md`, 'guest');
  const label = view.contentDOM.querySelector<HTMLElement>('td .cm-md-cell-text')!;
  let left = label.textContent!.indexOf(before) + before.length;
  expect(left).toBeGreaterThanOrEqual(before.length);
  const texts = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
  let node = texts.nextNode()!;
  for (; left > node.textContent!.length; node = texts.nextNode()!) left -= node.textContent!.length;
  const range = document.createRange();
  range.setStart(node, left);
  Object.assign(document, { caretRangeFromPoint: () => range });
  try {
    press(label);
  } finally {
    Reflect.deleteProperty(document, 'caretRangeFromPoint');
  }
  const field = view.contentDOM.querySelector<HTMLTextAreaElement>('.cm-md-cellinput')!;
  expect(field.value.slice(0, field.selectionStart) + '¦' + field.value.slice(field.selectionStart)).toBe(marked);
});

it('keeps the drawn links of a table when the page context is set again with equal parts', () => {
  const context = { pageId: 'HOST', pagePath: 'notes/one.md', space: 'eng', navigate: vi.fn() };
  const config = new Compartment();
  const view = new EditorView({
    state: EditorState.create({
      doc: 'Intro\n\n| A |\n| --- |\n| [Two](../two.md) |',
      extensions: [markdownEditorExtensions(), livePreview, config.of(livePreviewConfig(true, context))],
    }), parent: document.body,
  });
  views.push(view);
  const drawn = view.contentDOM.querySelector('td a')!;
  view.dispatch({ effects: config.reconfigure(livePreviewConfig(true, { ...context })) });
  expect(view.contentDOM.querySelector('td a')).toBe(drawn);
  view.dispatch({ effects: config.reconfigure(livePreviewConfig(true, { ...context, pagePath: 'one.md' })) });
  expect(view.contentDOM.querySelector('td a')).not.toBe(drawn);
});

it('follows a changed definition in a table cell that stays as it is', () => {
  const { view } = mount('Intro\n\n| A |\n| --- |\n| [Ref][g] |\n\n[g]: https://example.com/one');
  const address = () => view.contentDOM.querySelector('td a')?.getAttribute('href');
  expect(address()).toBe('https://example.com/one');
  const from = view.state.doc.length - 'one'.length;
  view.dispatch({ changes: { from, to: view.state.doc.length, insert: 'two' } });
  expect(address()).toBe('https://example.com/two');
});

it('links bare addresses in a table of an edit share link', () => {
  const { view } = mount('Intro\n\n| A |\n| --- |\n| www.example.com |\n| me@example.com |', 'guest');
  expect(Array.from(view.contentDOM.querySelectorAll('td a[href]'), a => a.getAttribute('href'))).toEqual(['http://www.example.com', 'mailto:me@example.com']);
});

it('reads the reference definitions only for a table that uses one', () => {
  const doc = Text.of(['[^1]: https://example.com/', '[//]: # (folio-table: width=full)', '[g]: mapped.md', '[Two  words]: two.md', '[a\\|b]: pipe.md']);
  const tree = markdownLanguage.parser.parse(doc.toString());
  const read = (table: string) => documentReferenceDefinitions(doc, tree, [table]);
  expect(read('| [x] note[^1] [Guide](g) |\n[//]: # (folio-table: width=full)')).toBe('');
  expect(read('| [Guide][G] |')).toContain('[g]: mapped.md');
  expect(read('| [two words] |')).toContain('two.md');
  expect(read('| [Guide][ g ] |')).toContain('[g]: mapped.md');
  expect(read('| [a\\|b] |')).toContain('pipe.md');
  expect(read('| [Guide][g] note[^1] |')).not.toContain('[^1]');
});

it('reads the same definitions after an edit as from a fresh document', () => {
  const lines = Array.from({ length: 60 }, (_, i) => ['# Part', '[n' + i + ']: page' + i + '.md', '```', '> [q' + i + ']: quoted.md', '- item\n\n  [l' + i + ']: listed.md', 'Text [n1] and', '', '<!--'][(i * 7) % 8]);
  const table = '| ' + Array.from({ length: 60 }, (_, i) => `[n${i}] [q${i}] [l${i}]`).join(' ') + ' |';
  // A tree that stops short is what a long document has while it is typed in.
  const read = (text: string) => documentReferenceDefinitions(Text.of(text.split('\n')), markdownLanguage.parser.parse(''), [table]);
  const whole = (text: string) => {
    const doc = Text.of(text.split('\n'));
    return documentReferenceDefinitions(doc, markdownLanguage.parser.parse(text), [table]);
  };
  for (let i = 0; i < lines.length; i++) {
    read(lines.join('\n'));
    const edited = [...lines.slice(0, i), ...(i % 3 ? [lines[i] + 'x'] : []), ...(i % 4 ? [] : ['```']), ...lines.slice(i + 1)].join('\n');
    expect(read(edited)).toBe(whole(edited));
  }
});
