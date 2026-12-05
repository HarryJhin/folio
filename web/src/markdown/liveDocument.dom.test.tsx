// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import { Markdown } from './index';

afterEach(cleanup);

const sections = Array.from({ length: 36 }, (_, i) =>
  '## Section ' + i + '\n\n' + ('A paragraph for ' + i + '. ').repeat(24) + '\n\n[A link](https://example.com/guide)',
).join('\n\n');

function page(markdown: string, live = true) {
  return <MemoryRouter><Markdown markdown={markdown} space="example" pagePath="page.md" live={live} /></MemoryRouter>;
}

it('keeps a reader’s focused link and the other sections mounted during a collaborative edit', () => {
  const original = '# Document\n\nFirst paragraph.\n\n' + sections;
  const view = render(page(original));
  const heading = view.container.querySelector('#user-content-section-30')!;
  const link = heading.closest('.folio-collapsible')!.querySelector('a')!;
  link.focus();
  view.rerender(page(original.replace('First paragraph.', 'Edited paragraph.')));
  expect(view.container.textContent).toContain('Edited paragraph.');
  expect(view.container.querySelector('#user-content-section-30')).toBe(heading);
  expect(document.activeElement).toBe(link);
  view.rerender(page('# A new section\n\nAnother paragraph.\n\n' + original));
  expect(view.container.querySelector('#user-content-section-30')).toBe(heading);
});

it('uses the same heading ids, numbered blocks and collapsible ranges as the whole-document renderer', () => {
  const original = '# Document\n\n' + sections + '\n\n## Section 30\n\n- [ ] Next action\n\n| One | Two |\n| --- | --- |\n| 1 | 2 |';
  const live = render(page(original));
  const contents = (container: HTMLElement) => [...container.querySelectorAll('.folio-markdown > .folio-md-segment')]
    .flatMap(segment => [...segment.children].map(child => child.outerHTML));
  const staticView = render(page(original, false));
  expect(contents(live.container)).toEqual(contents(staticView.container));
  const updated = original.replace('## Section 0', '## Section 30').replace('A paragraph for 0.', 'TODO: Added.');
  live.rerender(page(updated));
  staticView.rerender(page(updated, false));
  expect(contents(live.container)).toEqual(contents(staticView.container));
});

it.each(['# Title', '## Collapsible'])('preserves focus in an unchanged paragraph under %s', title => {
  const markdown = title + '\n\nOpening.\n\n[Keep focus](https://example.com)\n\nLast.';
  const view = render(page(markdown));
  const link = view.getByRole('link');
  link.focus();
  for (const changed of ['Edited.', 'Inserted.\n\nOpening.', '']) {
    view.rerender(page(markdown.replace('Opening.', changed)));
    expect(view.getByRole('link')).toBe(link);
    expect(document.activeElement).toBe(link);
  }
});

it('keeps an inline link focused when its own paragraph is edited', () => {
  const markdown = 'Text before [Keep focus](https://example.com) in the same paragraph.';
  const view = render(page(markdown));
  const link = view.getByRole('link');
  link.focus();
  view.rerender(page(markdown.replace('Text before', 'Edited before')));
  expect(view.getByRole('link')).toBe(link);
  expect(document.activeElement).toBe(link);
});

it('keeps distant prose mounted when an opening paragraph is inserted or removed', () => {
  const prose = Array.from({ length: 150 }, (_, i) => '[Link ' + i + '](https://example.com/' + i + ')').join('\n\n');
  const view = render(page(prose));
  const link = view.getByRole('link', { name: 'Link 100' });
  link.focus();
  for (const updated of ['Added paragraph.\n\n' + prose, prose]) {
    view.rerender(page(updated));
    expect(document.activeElement).toBe(link);
    expect(view.getByRole('link', { name: 'Link 100' })).toBe(link);
  }
});

it('keeps a reference definition on its own side of a page tree', () => {
  const source = '## Before\n\n[Other side][ref]\n\n::pagetree{depth=2}\n\n## After\n\n[Same side][ref]\n\n[ref]: https://example.com/destination';
  const view = render(page(source));
  expect(view.queryByRole('link', { name: 'Other side' })).toBeNull();
  const link = view.getByRole('link', { name: 'Same side' });
  link.focus();
  view.rerender(page(source.replace('Other side', 'Edited on the other side')));
  expect(document.activeElement).toBe(link);
  expect(link.getAttribute('href')).toBe('https://example.com/destination');
});

it('reuses decorated code, a table and a text selection during an unrelated change', () => {
  const source = '# Title\n\nOpening.\n\nRead this paragraph.\n\n~~~text\ncode\n~~~\n\n| A | B |\n| --- | --- |\n| 1 | 2 |';
  const view = render(page(source));
  const text = view.getByText('Read this paragraph.').firstChild!;
  const range = document.createRange();
  range.selectNodeContents(text);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const code = view.container.querySelector('.folio-code-block');
  const table = view.getByRole('table');
  expect(code).not.toBeNull();
  view.rerender(page(source.replace('Opening.', 'Updated.')));
  expect(selection.toString()).toBe('Read this paragraph.');
  expect(view.container.querySelector('.folio-code-block')).toBe(code);
  expect(view.getByRole('table')).toBe(table);
});

it('keeps a text selection when characters before it change in the same paragraph', () => {
  const before = 'First words. Selected words.';
  const view = render(page(before));
  const text = view.getByText(before).firstChild!;
  const range = document.createRange();
  range.setStart(text, before.indexOf('Selected'));
  range.setEnd(text, before.length - 1);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  view.rerender(page('An edited opening. Selected words.'));
  expect(selection.toString()).toBe('Selected words');
  expect(selection.anchorNode).toBe(text);
});

it.each([
  ['## Intro\n\nParagraph here.\n\n[Keep focused](https://example.com)', 'Paragraph here.', '## New section\n\nParagraph here.'],
  ['| A | B |\n| --- | --- |\n| edit | here |\n| link | [Keep focused](https://example.com) |', 'edit', 'edited cell'],
])('retains a selected link across a structural edit', (source, before, after) => {
  const view = render(page(source));
  const link = view.getByRole('link');
  const text = link.firstChild!;
  link.focus();
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, 4);
  const selected = window.getSelection()!;
  selected.removeAllRanges();
  selected.addRange(range);
  view.rerender(page(source.replace(before, after)));
  expect(view.getByRole('link')).toBe(link);
  expect(document.activeElement).toBe(link);
  expect(selected.anchorNode).toBe(text);
  expect(selected.toString()).toBe('Keep');
  view.rerender(page(source.replace(before, after).replace('Keep focused', 'Updated label')));
  expect(view.getByRole('link').textContent).toBe('Updated label');
});

it('keeps the unique link in repeated paragraphs when their first region grows', () => {
  const source = Array.from({ length: 150 }, (_, i) => i === 96 ? '[Focus here](https://example.com)' : 'Repeated paragraph.').join('\n\n');
  const view = render(page(source));
  const link = view.getByRole('link');
  link.focus();
  view.rerender(page('Inserted paragraph.\n\n' + source));
  expect(view.getByRole('link')).toBe(link);
  expect(document.activeElement).toBe(link);
});

it('does not transfer focus from a deleted link to an identical link already on the page', () => {
  const source = '## First\n\nOpening.\n\n[Same](https://example.com)\n\n## Second\n\n[Same](https://example.com)';
  const view = render(page(source));
  const [first, second] = view.getAllByRole('link');
  first.focus();
  view.rerender(page(source.replace('[Same](https://example.com)', 'Removed.')));
  expect(view.getByRole('link')).toBe(second);
  expect(document.activeElement).not.toBe(second);
});

it('restores selection across an inline link and neighboring text when the paragraph moves', () => {
  const source = '## Original\n\nOpening to [Keep](https://example.com) and more.\n\n## Later\n\nAnother [Keep](https://example.com).';
  const view = render(page(source));
  const [link, duplicate] = view.getAllByRole('link');
  const from = link.firstChild!;
  const to = link.nextSibling!;
  link.focus();
  window.getSelection()!.setBaseAndExtent(from, 0, to, 9);
  view.rerender(page(source.replace('Opening to', '## New section\n\nOpening to')));
  expect(document.activeElement).toBe(link);
  expect(window.getSelection()!.toString()).toBe('Keep and more');
  expect(view.getAllByRole('link')[1]).toBe(duplicate);
});
