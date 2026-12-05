import { afterEach, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import { UI_LANGUAGES } from '../i18n/languages';
import { createHeadingIdCursor } from './headingIds';
import { extractHeadings } from './headings';
import * as pipeline from './pipeline';
import { ReadingSliceCache, splitPlainReadingSection } from './readingSlices';

const options = { space: 'demo', pagePath: 'guide.md' };
const body = Array.from({ length: 36 }, (_, i) => 'Paragraph ' + i + '. More ordinary words on the page.');
const source = (paragraphs = body, heading = '## A section') => [heading, ...paragraphs].join('\n\n');
afterEach(() => vi.restoreAllMocks());

it.each([false, true])('returns byte-identical section HTML across edits, including trailing whitespace (%s)', followedByText => {
  const cache = new ReadingSliceCache(options);
  const changed = [...body];
  changed[18] = 'A revised line.\nAnother line of text.';
  const edits = [source(), source(changed), source([...changed, 'One more paragraph.']), source(changed.slice(1), '### A different heading')];
  const render = vi.spyOn(pipeline, 'renderMarkdownToHtml');
  for (const [i, markdown] of edits.entries()) {
    const headings = extractHeadings(markdown).map(h => ({ ...h, slug: 'embed-guide-' + h.slug + '-2' }));
    const cursor = createHeadingIdCursor(headings);
    render.mockClear();
    const actual = cache.render(splitPlainReadingSection(markdown)!, cursor, followedByText);
    if (i === 1) expect(render.mock.calls.map(([md]) => md)).toEqual([changed[18]]);
    if (i === 2) expect(render.mock.calls.map(([md]) => md)).toEqual(['One more paragraph.']);
    expect(cursor.index).toBe(1);
    expect(actual).toBe(pipeline.renderMarkdownToHtml(markdown, { ...options, followedByText }, createHeadingIdCursor(headings)));
  }
});

it('keeps references, numbering, nested blocks and HTML in the full parser', () => {
  for (const block of ['[id]: https://example.com', '*[word]: term', 'A [word][id]', 'TODO ship', '- [ ] task', '> quoted',
    '12. an item', '## nested', '%% a comment %%', '^id', '<div>one</div>', '    indented', ':::aside', '| A | B |']) {
    expect(splitPlainReadingSection(source([...body, block]))).toBeUndefined();
  }
});

it('does not advance the heading cursor when its slug is missing', () => {
  const cursor = createHeadingIdCursor([]);
  const cache = new ReadingSliceCache(options);
  expect(cache.render(splitPlainReadingSection(source())!, cursor)).toBeUndefined();
  expect(cursor.index).toBe(0);
});

it('preserves CRLF, autolinks and repeated paragraphs, and removes a paragraph without parsing its neighbors', () => {
  const cache = new ReadingSliceCache(options);
  const repeated = Array(24).fill('A link to www.example.com and text.');
  const withWrap = 'First line.  \nNext line.';
  const first = source([withWrap, ...repeated], '### First heading').replaceAll('\n', '\r\n');
  const second = source(repeated, '### First heading').replaceAll('\n', '\r\n');
  const render = vi.spyOn(pipeline, 'renderMarkdownToHtml');
  for (const markdown of [first, second]) {
    const headings = extractHeadings(markdown);
    const expected = pipeline.renderMarkdownToHtml(markdown, options, createHeadingIdCursor(headings));
    render.mockClear();
    expect(cache.render(splitPlainReadingSection(markdown)!, createHeadingIdCursor(headings))).toBe(expected);
    if (markdown === second) expect(render).not.toHaveBeenCalled();
  }
});

it('keeps the translated hidden-block count after adding paragraphs in each interface language', async () => {
  const saved = i18n.language;
  try {
    for (const language of UI_LANGUAGES) {
      await i18n.changeLanguage(language);
      const cache = new ReadingSliceCache(options);
      for (const count of [21, 22, 25]) {
        const markdown = source(body.slice(0, count));
        const headings = extractHeadings(markdown);
        const actual = cache.render(splitPlainReadingSection(markdown)!, createHeadingIdCursor(headings));
        expect(actual).toBe(pipeline.renderMarkdownToHtml(markdown, options, createHeadingIdCursor(headings)));
      }
    }
  } finally {
    await i18n.changeLanguage(saved);
  }
});
