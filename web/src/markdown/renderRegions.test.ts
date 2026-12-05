import { describe, expect, it } from 'vitest';
import { extractHeadings } from './headings';
import { createHeadingIdCursor } from './headingIds';
import { createTableIndexCursor } from './tables';
import { createNoteIdCursor } from './noteIds';
import { createTodoCursor } from './todoMarks';
import { renderMarkdownToHtml } from './pipeline';
import { createReadingRegionSplitter, createRenderRegionSplitter, splitRenderRegions } from './renderRegions';

function html(source: string, regions: string[]): string {
  const heading = createHeadingIdCursor(extractHeadings(source));
  const table = createTableIndexCursor();
  const note = createNoteIdCursor();
  const todo = createTodoCursor();
  return regions.map(region => renderMarkdownToHtml(region, { space: 'eng', pagePath: 'Doc.md' }, heading, table, note, todo))
    .join('\n').replace(/>\s+</g, '><');
}

function expectParity(source: string, regions: string[]) {
  expect(regions.join('')).toBe(source);
  expect(html(source, regions)).toBe(html(source, [source]));
}

const paragraphs = Array.from({ length: 48 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n');

describe('render regions', () => {
  it('keeps every collapsible section intact, including subordinate headings and setext headings', () => {
    const source = 'Intro\n\nSection\n-------\n\nbody\n### Inside\n\ntext\n\n#### Deeper\n\n' + paragraphs + '\n## Next\ntext\n# End\n### Third\n\n### Last\nDone';
    const regions = splitRenderRegions(source);
    expect(regions.map(s => s.trimStart().split('\n')[0])).toEqual(['Intro', 'Section', '## Next', '# End', '### Third', '### Last']);
    expectParity(source, regions);
  });

  it('groups long headingless prose without splitting its blocks or changing line endings', () => {
    const source = ('\n\n' + paragraphs + '\n\n   ## Title\n\nlast\n').replaceAll('\n', '\r\n');
    const regions = splitRenderRegions(source);
    expect(regions.length).toBeGreaterThan(2);
    expect(regions.length).toBeLessThan(20);
    expect(regions.at(-1)?.startsWith('   ## Title')).toBe(true);
    expectParity(source, regions);
    for (const blank of ['', ' ', '\r\n\r\n']) expect(splitRenderRegions(blank)).toEqual([blank]);
  });

  it.each(['\n', '\r\n', '\r'])('preserves UTF-8 BOM and Markdown line endings in heading scopes (%j)', newline => {
    const source = ('\uFEFF   ## Section\n\n' + paragraphs + '\n\n##\n\n' + paragraphs + '\n\n## End').replaceAll('\n', newline);
    const regions = splitRenderRegions(source);
    expect(regions).toHaveLength(3);
    expect(regions[1].startsWith('##' + newline)).toBe(true);
    expectParity(source, regions);
  });

  it('keeps nested lists, callouts, tables, code, URLs and block anchors in their original context', () => {
    const blocks = [
      '- list\n  - [ ] nested TODO\n\n    continuation',
      '> [!tip] Advice\n>\n> body',
      '| heading | value |\n| --- | --- |\n| left | right |',
      '~~~markdown\n## example\n:::tabs\n[id]: /url\n<details>\n%%\n~~~',
      'Use <https://example.com/doc> and `:::tag` or `<details>`.',
      '^saved-block',
      '    code sample\n    ## text',
    ];
    const source = Array.from({ length: 5 }, () => blocks.join('\n\n')).join('\n\n');
    const regions = splitRenderRegions(source);
    expect(regions.length).toBeGreaterThan(1);
    expectParity(source, regions);
  });

  it('preserves heading scope when an empty list and a tab make a heading ambiguous', () => {
    const source = '1. \n\n\t# Code\n\n   ## Indented\n\n' + paragraphs;
    expectParity(source, splitRenderRegions(source));
  });

  it('keeps an unfinished list marker with its original surrounding blocks', () => {
    const source = paragraphs + '\n\n    one\n    two\n   \n1. \n\n# End';
    expect(splitRenderRegions(source)).toEqual([source]);
  });

  it.each([
    ['[Guide][name]', '[name]: <https://example.com/doc>'],
    ['A footnote[^one].', '[^one]: its body\n\n    next paragraph'],
    ['Use Term here.', '*[Term]: glossary definition'],
    ['Use Term here.', '> *[Term]: nested definition'],
    ['<details open>\n<summary>Details</summary>', '</details>'],
    ['text with <i>', 'closes later</i>'],
    ['<!-- unfinished', 'the remaining text'],
    [':::tabs', ':::'],
    ['%% hidden', 'end %%'],
    ['$$x', 'y$$'],
    ['| column |\n| --- |\n| value |', '[//]: # (folio-table: w=1:40%)'],
  ])('keeps document-wide syntax together for %s', (before, after) => {
    const source = before + '\n\n## First\n\ninside\n\n## Second\n\n' + after;
    expect(splitRenderRegions(source)).toEqual([source]);
  });

  it('retains distant regions after inserting or deleting the first paragraph', () => {
    const source = Array.from({ length: 1200 }, (_, n) => `Paragraph ${n + 1}. More information about the topic.`).join('\n\n');
    const baseline = splitRenderRegions(source);
    const unchanged = new Set(baseline);
    const inserted = 'New opening.\n\n' + source;
    const removed = source.slice(source.indexOf('\n\n') + 2);
    for (const edit of [inserted, removed]) {
      const regions = splitRenderRegions(edit);
      expect(regions.join('')).toBe(edit);
      expect(regions.filter(region => unchanged.has(region)).length).toBeGreaterThan(baseline.length * 0.9);
    }
  });

  it('keeps a distant link in the same render region after editing repeated paragraphs', () => {
    const split = createRenderRegionSplitter();
    const link = '[Keep focus here](https://example.com)';
    const source = Array.from({ length: 150 }, (_, i) => i === 96 ? link : 'Repeated paragraph.').join('\n\n');
    const focused = split(source).find(part => part.includes(link))!;
    const edits = [
      'Inserted paragraph.\n\n' + source,
      source.replace('Repeated paragraph.', 'A different opening.'),
      source.replace('Repeated paragraph.\n\n', ''),
      'A new section.\n\n'.repeat(200) + source,
    ];
    for (const edit of edits) {
      const parts = split(edit);
      expect(parts.find(part => part.includes(link))).toBe(focused);
      expect(parts.join('')).toBe(edit);
      expect(Math.max(...parts.map(part => part.trim().split('\n\n').length))).toBeLessThanOrEqual(24);
    }
  });

  it('maps source boundaries before adding reference definitions to CRLF regions', () => {
    const split = createReadingRegionSplitter();
    const source = '[ref]: /manual\r\n\r\n' + Array.from({ length: 150 }, (_, i) =>
      i === 96 ? 'Keep this [link][ref].' : 'See [ref].',
    ).join('\r\n\r\n');
    const focused = split(source).find(part => part.includes('Keep this'))!;
    const edit = 'New opening.\r\n\r\n' + source;
    expect(split(edit).find(part => part.includes('Keep this'))).toBe(focused);
    expect(html(edit, split(edit))).toBe(html(edit, [edit]));
  });

  it('discards a mapped boundary if it becomes part of a collapsible section', () => {
    const split = createRenderRegionSplitter();
    const source = Array.from({ length: 80 }, () => 'Repeated paragraph.').join('\n\n');
    expect(split(source).length).toBeGreaterThan(1);
    const edit = '## Heading\n\n' + source;
    expect(split(edit)).toEqual([edit]);
    expectParity(edit, split(edit));
  });

  it('reuses previous input across edits without retaining stale block or section boundaries', () => {
    const split = createRenderRegionSplitter();
    const source = '# Intro\n\n' + paragraphs + '\n\n## Last\n\nend.';
    const edits = [
      source, source.replace('Paragraph 20.', 'Updated 20.'),
      source.replace('Paragraph 20.', ':::tabs'),
      source.replace('Paragraph 8.', '```js'), source.replace('Paragraph 8.', '## Earlier'),
      source.replace('## Last', '   > ## Nested'), source.slice(17), source.slice(17) + '\n\n[ref]: /dest', '',
    ];
    for (const edit of edits) {
      const regions = split(edit);
      expectParity(edit, regions);
      expect(split(edit)).toBe(regions);
    }
  });
});
