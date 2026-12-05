import type { SyntaxNode } from '@lezer/common';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

const referenceParser = unified().use(remarkParse).use(remarkGfm);

export function standardReference(source: string, block: SyntaxNode): string | undefined {
  if (block.from && source[block.from - 1] !== '\n') return;
  const label = block.getChild('LinkLabel');
  if (!label) return;
  const name = source.slice(label.from + 1, label.to - 1);
  if (name.startsWith('^') || name.trim() === '//') return;
  const separated = (a: SyntaxNode, b: SyntaxNode) => /\n[ \t]*\n/.test(source.slice(a.to, b.from));
  const before = block.prevSibling;
  const after = block.nextSibling;
  if (before && before.name !== 'LinkReference' && !separated(before, block)) return;
  if (after && after.name !== 'LinkReference' && !separated(block, after)) return;
  return source.slice(block.from, block.to);
}

export function createReferenceContext() {
  let previous = '';
  let valid = false;
  return (source: string, regions: string[], definitions: string[]): string[] => {
    if (regions.length < 2 || !definitions.length) return regions;
    const prefix = definitions.join('\n\n') + '\n\n';
    const consumers = regions.filter(region => region.includes('[')).length;
    if (prefix.length * consumers > Math.max(8192, source.length * 2)) return [source];
    if (prefix !== previous) {
      previous = prefix;
      const nodes = referenceParser.parse(prefix).children;
      valid = nodes.length === definitions.length && nodes.every(node => node.type === 'definition');
    }
    if (!valid) return [source];
    return regions.map(region => {
      if (!region.includes('[')) return region;
      return prefix + (region.startsWith('\uFEFF') ? region.slice(1) : region);
    });
  };
}
