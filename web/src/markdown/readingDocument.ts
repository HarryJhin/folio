import { splitMermaidFences, type MarkdownSegment } from '@shared/markdownFences';
import { mdxToMarkdown } from '@shared/mdxMarkdown';
import { splitFormDirectives, type MarkdownSegmentWithFormEmbed } from './formSplit';
import { stripFrontmatter } from './frontmatter';
import { createSlugDeduper, extractHeadings, parseHeadings, type HeadingInfo } from './headings';
import { createHeadingIdCursor, type HeadingIdCursor } from './headingIds';
import { splitPagetreeDirectives } from './pagetreeSplit';
import { renderMarkdownToHtml, type RenderOptions } from './pipeline';
import { ReadingSliceCache, splitPlainReadingSection } from './readingSlices';
import { createReadingRegionSplitter, createRenderRegionSplitter } from './renderRegions';

type Segment = MarkdownSegmentWithFormEmbed;
type Island = Exclude<Segment, { type: 'text' }>;
type Html = { type: 'html'; innerHtmlProp: { __html: string } };
export type ReadingRegion = (Html | Island) & { key: number };

interface Counters { table: number; note: number; todo: number }
interface CachedHtml {
  html: Html;
  options: RenderOptions;
  start: Counters;
  count: Counters;
  followedByText: boolean;
  slugs: (string | undefined)[];
}
interface Region {
  segment: Segment;
  key: number;
  cached?: CachedHtml;
}

function hasDirective(source: string): boolean {
  return source.includes(':pagetree') || source.includes(':form');
}

function sameSegment(a: Segment, b: Segment): boolean {
  switch (a.type) {
    case 'text': return b.type === a.type && b.value === a.value;
    case 'mermaid':
    case 'base': return b.type === a.type && b.code === a.code;
    case 'pagetree': return b.type === a.type && b.depth === a.depth;
    case 'form-embed': return b.type === a.type && b.pageId === a.pageId;
  }
}

function headingsMatch(cursor: HeadingIdCursor, slugs: CachedHtml['slugs']) {
  return slugs.every((slug, i) => slug === cursor.headings[cursor.index + i]?.slug);
}

function renderRegion(region: Region, options: RenderOptions, headings: HeadingIdCursor, counters: Counters, followedByText: boolean, slices?: ReadingSliceCache): ReadingRegion {
  const { segment, key, cached } = region;
  if (segment.type !== 'text') return { ...segment, key };
  if (cached && cached.options === options && cached.followedByText === followedByText && headingsMatch(headings, cached.slugs) &&
    (!cached.count.table || counters.table === cached.start.table) &&
    (!cached.count.note || counters.note === cached.start.note) &&
    (!cached.count.todo || counters.todo === cached.start.todo)) {
    headings.index += cached.slugs.length;
    counters.table += cached.count.table;
    counters.note += cached.count.note;
    counters.todo += cached.count.todo;
    return { ...cached.html, key };
  }
  const headingStart = headings.index;
  const start = { ...counters };
  const tables = { index: start.table }, notes = { index: start.note }, todos = { index: start.todo };
  const section = slices && splitPlainReadingSection(segment.value);
  const value = (section && slices.render(section, headings, followedByText))
    ?? renderMarkdownToHtml(segment.value, { ...options, followedByText }, headings, tables, notes, todos);
  const html = { type: 'html' as const, innerHtmlProp: { __html: value } };
  region.cached = {
    html, start, options, followedByText,
    count: { table: tables.index - start.table, note: notes.index - start.note, todo: todos.index - start.todo },
    slugs: Array.from({ length: headings.index - headingStart }, (_, i) => headings.headings[headingStart + i]?.slug),
  };
  counters.table = tables.index;
  counters.note = notes.index;
  counters.todo = todos.index;
  return { ...html, key };
}

export class ReadingDocument {
  private previous: Region[] = [];
  private nextKey = 0;
  private sliceOptions?: RenderOptions;
  private slices?: ReadingSliceCache;
  private directives = new Map<string, Segment[]>();
  private headingSources = new Map<string, HeadingInfo[]>();
  private readonly splitHeadings = createReadingRegionSplitter();
  private readonly directiveSplitters: ReturnType<typeof createRenderRegionSplitter>[] = [];
  private readonly splitters: ReturnType<typeof createRenderRegionSplitter>[] = [];

  constructor(private readonly live: boolean, private readonly embeddedPageId?: string) {}

  private reconcile(segments: Segment[]) {
    const previous = this.previous;
    let first = 0;
    while (first < previous.length && first < segments.length && sameSegment(previous[first].segment, segments[first])) first++;
    let tail = 0;
    while (tail < previous.length - first && tail < segments.length - first &&
      sameSegment(previous[previous.length - 1 - tail].segment, segments[segments.length - 1 - tail])) tail++;
    this.previous = segments.map((segment, i) => {
      if (i < first) return previous[i];
      if (i >= segments.length - tail) return previous[previous.length - (segments.length - i)];
      const old = i < previous.length - tail ? previous[i] : undefined;
      if (old && sameSegment(old.segment, segment)) return old;
      return { segment, key: old?.segment.type === segment.type ? old.key : this.nextKey++ };
    });
    return this.previous;
  }

  private collectHeadings(parts: readonly string[]): HeadingInfo[] {
    const next = new Map<string, HeadingInfo[]>();
    const dedupe = createSlugDeduper();
    const all: HeadingInfo[] = [];
    for (const source of parts) {
      const headings = this.headingSources.get(source) ?? next.get(source) ?? parseHeadings(splitPlainReadingSection(source)?.heading ?? source, text => text);
      next.set(source, headings);
      for (const heading of headings) all.push({ ...heading, slug: dedupe(heading.slug) });
    }
    this.headingSources = next;
    return all;
  }

  private splitIslands(segments: MarkdownSegment[]): Segment[] {
    const parts: Segment[] = [];
    const next = new Map<string, Segment[]>();
    let index = 0;
    for (const segment of segments) {
      if (segment.type !== 'text' || !hasDirective(segment.value)) {
        parts.push(segment);
        continue;
      }
      const split = this.live ? this.directiveSplitters[index++] ??= createRenderRegionSplitter() : undefined;
      for (const value of split ? split(segment.value) : [segment.value]) {
        if (!hasDirective(value)) {
          parts.push({ type: 'text', value });
          continue;
        }
        const islands = this.directives.get(value) ?? splitFormDirectives(splitPagetreeDirectives([{ type: 'text', value }]));
        next.set(value, islands);
        parts.push(...islands);
      }
    }
    this.directives = next;
    this.directiveSplitters.length = index;
    return parts;
  }

  render(markdown: string, mdx: boolean, options: RenderOptions): ReadingRegion[] {
    const body = stripFrontmatter(markdown);
    const segments = this.splitIslands(splitMermaidFences(mdx ? mdxToMarkdown(body) : markdown));
    const parts: Segment[] = [];
    let index = 0;
    let bodyParts: string[] | undefined;
    for (const segment of segments) {
      if (!this.live || segment.type !== 'text') {
        parts.push(segment);
        continue;
      }
      const split = this.splitters[index] ??= createReadingRegionSplitter();
      index++;
      const regions = split(segment.value);
      if (segments.length === 1 && segment.value === body) bodyParts = regions;
      for (const value of regions) parts.push({ type: 'text', value });
    }
    this.splitters.length = index;
    const headings = this.live ? this.collectHeadings(bodyParts ?? this.splitHeadings(body)) : extractHeadings(markdown);
    const cursor = createHeadingIdCursor(this.embeddedPageId
      ? headings.map(heading => ({ ...heading, slug: 'embed-' + this.embeddedPageId + '-' + heading.slug }))
      : headings);
    const counters: Counters = { table: 0, note: 0, todo: 0 };
    if (this.live && this.sliceOptions !== options) {
      this.slices = new ReadingSliceCache(options);
      this.sliceOptions = options;
    }
    return this.reconcile(parts).map((region, i) => renderRegion(
      region, options, cursor, counters, parts[i + 1]?.type === 'text', this.slices,
    ));
  }
}
