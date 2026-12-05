import { expect, it } from 'vitest';
import { createHeadingIdCursor } from './headingIds';
import { extractHeadings } from './headings';
import { renderMarkdownToHtml } from './pipeline';
import { createReadingRegionSplitter, splitRenderRegions } from './renderRegions';

const options = { space: 'eng', pagePath: 'Guide.md' };

function html(source: string, regions: string[]) {
  const cursor = createHeadingIdCursor(extractHeadings(source));
  return regions.map(part => renderMarkdownToHtml(part, options, cursor)).filter(Boolean).join('\n').replace(/>\s+</g, '><').trim();
}

it('renders forward and backward references, images, and headings with document-order precedence', () => {
  const source = [
    '## Read [the guide][Ref]',
    'Read [ref][] or [REF].',
    '## Illustration',
    '![Diagram][picture]',
    '[ref]: <https://example.com/first>\n  "Guide title"',
    '[REF]: https://example.com/later',
    '[picture]: image.png',
    '## Related',
    'Read [the same guide][ref].',
  ].join('\n\n');
  const regions = createReadingRegionSplitter()(source);
  expect(regions.length).toBeGreaterThan(1);
  expect(html(source, regions)).toBe(html(source, [source]));
  expect(html(source, regions)).toContain('title="Guide title"');
  expect(html(source, regions)).not.toContain('example.com/later');
  expect(splitRenderRegions(source).join('')).toBe(source);
});

it('keeps cached long prose independent of a definition edit and refreshes its consumers', () => {
  const paras = Array.from({ length: 1200 }, (_, i) => 'Paragraph ' + i + '. More information.');
  paras[100] += ' See [guide].';
  const source = paras.join('\n\n') + '\n\n[guide]: https://example.com/old';
  const split = createReadingRegionSplitter();
  const regions = split(source);
  const edit = source.replace('example.com/old', 'example.com/new');
  const updated = split(edit);
  expect(regions.length).toBeGreaterThan(20);
  expect(updated.filter((part, i) => part === regions[i]).length).toBeGreaterThan(regions.length * 0.9);
  const consumer = updated.find(part => part.includes('See [guide].'))!;
  expect(renderMarkdownToHtml(consumer, options)).toContain('href="https://example.com/new"');
  expect(split(source.replace('See [guide].', 'Read [guide].')).length).toBeGreaterThan(20);
});

it('keeps definitions local to one original segment and out of an unfinished code fence', () => {
  const split = createReadingRegionSplitter();
  const first = '## A\n\nSee [ref].\n\n[ref]: /local\n\n## B\n\n```txt\n[ref] in code';
  const regions = split(first);
  expect(regions.length).toBeGreaterThan(1);
  expect(html(first, regions)).toBe(html(first, [first]));
  const second = '## Other\n\nSee [ref].\n\n## More';
  expect(html(second, split(second))).toBe(html(second, [second]));
  expect(html(second, split(second))).not.toContain('href="/local"');
});

it.each(['[^n]: footnote', '*[Term]: glossary', '[//]: # (folio-table: bg=A1:yellow)', '> [nested]: /dest', '[broken]: <unfinished', '<details>\n\nopen'])(
  'keeps the original render when definitions coexist with %s', extra => {
    const source = '[guide]: /dest\n\n## First\n\n[guide]\n\n## Second\n\n' + extra;
    expect(createReadingRegionSplitter()(source)).toEqual([source]);
  },
);

it('bounds the amount of definition text copied across heavily referenced sections', () => {
  const source = Array.from({ length: 100 }, (_, i) => '## Section ' + i + '\n\n[Item ' + i + ']').join('\n\n')
    + '\n\n' + Array.from({ length: 100 }, (_, i) => '[Item ' + i + ']: https://example.com/' + i).join('\n');
  expect(createReadingRegionSplitter()(source)).toEqual([source]);
});
