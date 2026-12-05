import { TreeFragment, type SyntaxNode, type Tree } from '@lezer/common';
import { GFM, parser } from '@lezer/markdown';
import { createReferenceContext, standardReference } from './readingReferences';

const markdown = parser.configure(GFM);
const MIN_REGION_BLOCKS = 6;
const MAX_REGION_BLOCKS = 24;
const heading = /^(?:ATX|Setext)Heading([1-6])$/;
const documentSyntax = /\]\\?:|:{3}|<(?=[a-z!/?])|%%|\$\$|&(?:rsqb|rbrack|colon|#(?:0*(?:93|58)|x0*(?:5d|3a)));/gi;
const codeNodes = new Set(['FencedCode', 'CodeBlock', 'InlineCode']);

function literalMarker(block: SyntaxNode, position: number, marker: string): boolean {
  for (let node: SyntaxNode | null = block.resolveInner(position, 1); node && node.name !== 'Document'; node = node.parent) {
    if (codeNodes.has(node.name) || (marker === '<' && node.name === 'Autolink')) return true;
  }
  return false;
}

function contentBoundary(source: string, block: SyntaxNode, count: number): boolean {
  if (count < MIN_REGION_BLOCKS) return false;
  if (count >= MAX_REGION_BLOCKS) return true;
  let hash = 2166136261;
  for (let at = block.from; at < block.to; at++) {
    hash = Math.imul(hash ^ source.charCodeAt(at), 16777619);
  }
  return ((hash ^ (hash >>> 16)) & 7) === 0;
}

function regionsFromTree(source: string, tree: Tree, definitions?: string[], retained?: ReadonlySet<number>): string[] {
  const guard = source.search(documentSyntax) !== -1;
  const delimiterBlocks = new Map<string, number>();
  const regions: string[] = [];
  let start = 0;
  let startBlock = 0;
  let previousEnd = 0;
  let blockIndex = 0;
  let section = 0;
  const candidates: { block: SyntaxNode; from: number; index: number }[] = [];

  function finish(end: number, endBlock: number) {
    for (const candidate of candidates) {
      const remaining = endBlock - startBlock;
      if (retained?.size && remaining <= MAX_REGION_BLOCKS) break;
      const count = candidate.index - startBlock;
      const target = retained?.size ? Math.ceil(remaining / Math.ceil(remaining / MAX_REGION_BLOCKS)) : MAX_REGION_BLOCKS;
      if (count < target && !contentBoundary(source, candidate.block, count)) continue;
      regions.push(source.slice(start, candidate.from));
      start = candidate.from;
      startBlock = candidate.index;
    }
    regions.push(source.slice(start, end));
    start = end;
    startBlock = endBlock;
    candidates.length = 0;
  }

  for (let block = tree.topNode.firstChild; block; block = block.nextSibling) {
    if (block.name === 'OrderedList' || block.name === 'BulletList' || block.name === 'Blockquote') {
      if (/^ {0,3}(?:#{1,6}(?:[ \t]|$)|(?:=+|-+|[+*]|\d{1,9}[.)])[ \t]*$)/m.test(source.slice(block.from, block.to))) return [source];
    }
    if (definitions && block.name === 'LinkReference') {
      const definition = standardReference(source, block);
      if (!definition) return [source];
      definitions.push(definition);
    } else if (guard && !codeNodes.has(block.name)) {
      for (const match of source.slice(block.from, block.to).matchAll(documentSyntax)) {
        const marker = match[0];
        if (literalMarker(block, block.from + match.index, marker)) continue;
        if (marker !== '%%' && marker !== '$$') return [source];
        const other = delimiterBlocks.get(marker);
        if (other !== undefined && other !== block.from) return [source];
        delimiterBlocks.set(marker, block.from);
      }
    }

    const rank = Number(heading.exec(block.name)?.[1]) || 0;
    if (rank && rank <= section) section = 0;
    if (!section && blockIndex > startBlock) {
      let lineStart = block.from;
      while (lineStart > 0 && /[ \t]/.test(source[lineStart - 1])) lineStart--;
      const blankBefore = /\n[\t \r]*\n/.test(source.slice(previousEnd, lineStart));
      const attachesToPrevious = block.name === 'Paragraph' && /\^|&(?:Hat|#(?:0*94|x0*5e));/i.test(source.slice(block.from, block.to));
      if ((rank || blankBefore) && !attachesToPrevious && source[lineStart] !== '\uFEFF') {
        if ((rank && rank <= 3) || retained?.has(lineStart)) finish(lineStart, blockIndex);
        else candidates.push({ block, from: lineStart, index: blockIndex });
      }
    }
    if (!section && (rank === 2 || rank === 3)) section = rank;
    previousEnd = block.to;
    blockIndex++;
  }
  finish(source.length, blockIndex);
  return regions;
}

function markdownText(source: string): string {
  if (source.charCodeAt(0) !== 0xfeff && !source.includes('\r')) return source;
  return source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function originalRegions(source: string, text: string, regions: string[]): string[] {
  if (source === text) return regions;
  if (regions.length === 1) return [source];
  let end = 0;
  const bomLength = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  let crlf = source.indexOf('\r\n');
  return regions.map((region, index) => {
    const start = end;
    end += region.length + (index === 0 ? bomLength : 0);
    while (crlf >= 0 && crlf < end) {
      end++;
      crlf = source.indexOf('\r\n', crlf + 2);
    }
    return source.slice(start, end);
  });
}

export function splitRenderRegions(source: string): string[] {
  const text = markdownText(source);
  return originalRegions(source, text, regionsFromTree(text, markdown.parse(text)));
}

function createSplitter(references?: ReturnType<typeof createReferenceContext>): (source: string) => string[] {
  let previousSource = '';
  let previousText = '';
  let regions = [''];
  let fragments: readonly TreeFragment[] = [];
  let boundaries: number[] = [];
  return source => {
    if (source === previousSource) return regions;
    const text = markdownText(source);
    let from = 0;
    let toA = previousText.length;
    let toB = text.length;
    while (from < toA && from < toB && previousText.charCodeAt(from) === text.charCodeAt(from)) from++;
    while (toA > from && toB > from && previousText.charCodeAt(toA - 1) === text.charCodeAt(toB - 1)) {
      toA--;
      toB--;
    }
    const reusable = TreeFragment.applyChanges(fragments, [{ fromA: from, fromB: from, toA, toB }]);
    const tree = markdown.parse(text, reusable);
    fragments = TreeFragment.addTree(tree);
    previousSource = source;
    previousText = text;
    const definitions: string[] | undefined = references ? [] : undefined;
    const retained = new Set<number>();
    for (const position of boundaries) {
      if (position >= toA) retained.add(position + toB - toA);
      else if (position <= from) retained.add(position);
    }
    const raw = regionsFromTree(text, tree, definitions, retained);
    regions = originalRegions(source, text, raw);
    if (references && definitions) regions = references(source, regions, definitions);
    boundaries = [];
    let offset = 0;
    for (let i = 0; i + 1 < regions.length; i++) {
      offset += raw[i].length;
      boundaries.push(offset);
    }
    return regions;
  };
}

export function createRenderRegionSplitter(): (source: string) => string[] {
  return createSplitter();
}

export function createReadingRegionSplitter(): (source: string) => string[] {
  return createSplitter(createReferenceContext());
}
