import type { HeadingIdCursor } from './headingIds';
import { t } from './i18n/register';
import { renderMarkdownToHtml, type RenderOptions } from './pipeline';

export interface PlainReadingSection {
  heading: string;
  paragraphs: string[];
}

const MIN_PARAGRAPHS = 12;
const plainLine = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,;:!?'"’‘“”()—–·。！？、，：；…-]*$/u;

function plain(text: string): boolean {
  return !text.includes('TODO') && text.split('\n').every(line => plainLine.test(line) && !/^\d{1,9}[.)](?: |$)/.test(line));
}

export function splitPlainReadingSection(source: string): PlainReadingSection | undefined {
  const text = source.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
  const lineEnd = text.indexOf('\n');
  if (lineEnd < 0) return;
  const heading = text.slice(0, lineEnd);
  const title = /^#{2,3} (.+)$/.exec(heading)?.[1];
  if (!title || !plain(title)) return;
  const paragraphs = text.slice(lineEnd + 1).replace(/^(?:[ \t]*\n)+/, '').split(/\n(?:[ \t]*\n)+/);
  if (paragraphs.length < MIN_PARAGRAPHS || !paragraphs.every(plain)) return;
  return { heading, paragraphs };
}

interface RenderedSection {
  heading: string;
  count: number;
  followedByText: boolean;
  before: string;
  after: string;
  paragraphs: Map<string, string>;
}

function paragraphMarkup(html: string, count: number): string[] | undefined {
  if (!html.startsWith('<p>') || !html.endsWith('</p>')) return;
  const parts = html.slice(3, -4).split('</p>\n<p>');
  if (parts.length === count) return parts.map(part => '<p>' + part + '</p>');
}

const bodyStart = '<div class="folio-collapsible-body">\n';
const bodyEnd = '</div><div class="folio-collapsible-stub">';

function resizeStub(after: string, oldCount: number, count: number): string | undefined {
  if (count === oldCount) return after;
  const oldLabel = t('collapsible.hiddenBlocks', { count: oldCount });
  const label = t('collapsible.hiddenBlocks', { count });
  // Only plain localized text can be spliced into sanitized markup.
  if (!/^[\p{L}\p{M}\p{N}\p{Zs}]+$/u.test(label) || label.includes('TODO')) return;
  const ending = '</div></div>';
  if (!after.endsWith(bodyEnd + oldLabel + ending)) return;
  return after.slice(0, -oldLabel.length - ending.length) + label + ending;
}

export class ReadingSliceCache {
  private readonly sections = new Map<string, RenderedSection>();

  constructor(private readonly options: RenderOptions) {}

  render(section: PlainReadingSection, headings: HeadingIdCursor, followedByText = false): string | undefined {
    const slug = headings.headings[headings.index]?.slug;
    if (!slug) return;
    const { heading, paragraphs } = section;
    const count = paragraphs.length;
    const cached = this.sections.get(slug);
    let before: string;
    let after: string;
    const next = new Map<string, string>();
    if (cached && cached.heading === heading && cached.followedByText === followedByText) {
      const resized = resizeStub(cached.after, cached.count, count);
      if (resized === undefined) return;
      before = cached.before;
      after = resized;
      const missing = new Set<string>();
      for (const text of paragraphs) {
        const html = cached.paragraphs.get(text);
        if (html === undefined) missing.add(text);
        else next.set(text, html);
      }
      if (missing.size) {
        const html = renderMarkdownToHtml([...missing].join('\n\n'), { ...this.options, followedByText: false });
        const parts = paragraphMarkup(html, missing.size);
        if (!parts) return;
        let index = 0;
        for (const text of missing) next.set(text, parts[index++]);
      }
    } else {
      const html = renderMarkdownToHtml([heading, ...paragraphs].join('\n\n'), { ...this.options, followedByText }, { ...headings });
      const start = html.indexOf(bodyStart);
      const end = html.lastIndexOf(bodyEnd);
      if (start < 0 || end < start) return;
      const from = start + bodyStart.length;
      const to = followedByText ? end - 1 : end;
      const parts = paragraphMarkup(html.slice(from, to), count);
      if (!parts) return;
      before = html.slice(0, from);
      after = html.slice(to);
      paragraphs.forEach((text, i) => next.set(text, parts[i]));
    }
    this.sections.delete(slug);
    this.sections.set(slug, { heading, count, followedByText, before, after, paragraphs: next });
    if (this.sections.size > 8) this.sections.delete(this.sections.keys().next().value!);
    headings.index++;
    return before + paragraphs.map(text => next.get(text)!).join('\n') + after;
  }
}
