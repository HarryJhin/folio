import { TreeFragment, type SyntaxNode, type Tree } from '@lezer/common';
import { parser } from '@lezer/markdown';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { visit } from 'unist-util-visit';
import { decodeString } from 'micromark-util-decode-string';
import { normalizeIdentifier } from 'micromark-util-normalize-identifier';
import type { DocText } from './live-decorations';

interface ReferenceDefinition {
  from: number;
  url: string;
  markdown: string;
}

const cache = new WeakMap<DocText, Map<string, ReferenceDefinition>>();

let lastParse: { text: string; tree: Tree } | undefined;

/** Parses the whole text, reusing the parts it has in common with the text parsed before it (typing in a long document). */
function parseWhole(text: string): Tree {
  let fragments: readonly TreeFragment[] | undefined;
  if (lastParse) {
    const before = lastParse.text;
    let from = 0;
    while (from < before.length && from < text.length && before.charCodeAt(from) === text.charCodeAt(from)) from++;
    let toA = before.length;
    let toB = text.length;
    while (toA > from && toB > from && before.charCodeAt(toA - 1) === text.charCodeAt(toB - 1)) {
      toA--;
      toB--;
    }
    fragments = TreeFragment.applyChanges(TreeFragment.addTree(lastParse.tree), [{ fromA: from, toA, fromB: from, toB }]);
  }
  const tree = parser.parse(text, fragments);
  lastParse = { text, tree };
  return tree;
}

function definitions(doc: DocText, tree: Tree): Map<string, ReferenceDefinition> {
  const cached = cache.get(doc);
  if (cached) return cached;
  const found = new Map<string, ReferenceDefinition>();
  const wholeTree = tree.length < doc.length ? parseWhole(doc.sliceString(0, doc.length)) : tree;
  wholeTree.iterate({
    enter(ref) {
      if (ref.name !== 'LinkReference') return !ref.type.is('LeafBlock');
      const label = ref.node.getChild('LinkLabel');
      const url = ref.node.getChild('URL');
      if (!label || !url) return false;
      const name = doc.sliceString(label.from + 1, label.to - 1);
      const key = normalizeIdentifier(name);
      if (!found.has(key)) {
        const raw = doc.sliceString(url.from, url.to);
        found.set(key, {
          from: ref.from,
          url: decodeString(raw.startsWith('<') ? raw.slice(1, -1) : raw),
          markdown: `[${name}]: ${raw}`,
        });
      }
      return false;
    },
  });
  cache.set(doc, found);
  return found;
}

/** Every `[name]` with a definition, but not a footnote (`[^1]: …`) or the settings line of a table (`[//]: # …`). */
const DEFINED_NAME = /\[(?!\^|\/\/\]: #)(?:\\.|[^\\[\]])+\](?=:)/g;

const definedNames = new WeakMap<DocText, string[]>();

/** Blanks and escapes are dropped, so that no spelling of a name is missed. */
const foldNames = (text: string) => normalizeIdentifier(text).replace(/[\s\\]/g, '');

/**
 * The document's definitions that start in the range, as markdown, when one of
 * `sources` uses any.
 * Reading them walks the whole document, on every change of it, so the names
 * are compared first.
 */
export function documentReferenceDefinitions(doc: DocText, tree: Tree, sources: readonly string[], from = 0, to = doc.length): string {
  let names = definedNames.get(doc);
  if (!names) {
    names = (doc.sliceString(0, doc.length).match(DEFINED_NAME) ?? []).map(foldNames);
    definedNames.set(doc, names);
  }
  if (!names.length) return '';
  const used = foldNames(sources.join('\n'));
  if (!names.some(name => used.includes(name))) return '';
  // A footnote whose text is one address parses as a definition too.
  return Array.from(definitions(doc, tree))
    .filter(([name, definition]) => !name.startsWith('^') && definition.from >= from && definition.from < to)
    .map(([, definition]) => definition.markdown).join('\n');
}

export function indirectLink(doc: DocText, tree: Tree, node: SyntaxNode): IndirectLink | undefined {
  const marks = node.getChildren('LinkMark');
  if (marks.length !== 2) return undefined;
  const label = node.getChild('LinkLabel');
  const name = label && label.to - label.from > 2
    ? doc.sliceString(label.from + 1, label.to - 1)
    : doc.sliceString(marks[0].to, marks[1].from);
  const reference = definitions(doc, tree).get(normalizeIdentifier(name));
  if (reference) return {
    from: node.from, to: node.to, labelFrom: marks[0].to, labelTo: marks[1].from,
    url: reference.url, definition: reference.markdown,
  };
  if (node.from === 0 || doc.sliceString(node.from - 1, node.from) !== '[' || doc.sliceString(node.to, node.to + 2) !== '](') return;
  const link = bracketedLink(doc, node);
  return link && { ...link, labelFrom: node.from, labelTo: node.to };
}

interface IndirectLink {
  from: number;
  to: number;
  labelFrom: number;
  labelTo: number;
  url: string;
  definition?: string;
}

type LinkBounds = Pick<IndirectLink, 'from' | 'to' | 'url'>;
const reader = unified().use(remarkParse).use(remarkGfm);
const blockLinks = new WeakMap<DocText, Map<number, Map<number, LinkBounds>>>();

function bracketedLink(doc: DocText, node: SyntaxNode): LinkBounds | undefined {
  let block = node;
  while (block.parent && !block.type.is('Block')) block = block.parent;
  let blocks = blockLinks.get(doc);
  if (!blocks) {
    blocks = new Map();
    blockLinks.set(doc, blocks);
  }
  const cached = blocks.get(block.from);
  if (cached) return cached.get(node.from - 1);
  const found = new Map<number, LinkBounds>();
  const source = doc.sliceString(block.from, block.to);
  visit(reader.parse(source), 'link', (link) => {
    const start = link.position?.start.offset;
    const end = link.position?.end.offset;
    if (start === undefined || end === undefined || !source.startsWith('[[', start)) return;
    const from = block.from + start;
    found.set(from, { from, to: block.from + end, url: link.url });
  });
  blocks.set(block.from, found);
  return found.get(node.from - 1);
}
