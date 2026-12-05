import { useLayoutEffect, useRef, type RefObject } from 'react';

interface Block {
  source: Node;
  node: Node;
  children?: Block[];
  created?: number;
}

const records = new WeakMap<Element, Block>();
let generation = 0;
export function readingGeneration(): number { return generation; }

function record(source: Node, node: Node): Block {
  const children = node instanceof Element && node.hasChildNodes() && !node.matches('pre, code, [data-math], [data-folio-embed]')
    ? Array.from(source.childNodes, (child, i) => record(child, node.childNodes[i]))
    : undefined;
  const block = { source, node, children, created: node instanceof Element ? ++generation : undefined };
  if (node instanceof Element) records.set(node, block);
  return block;
}

function directChild(parent: Node, node: Node): Node | null {
  let child: Node | null = node;
  while (child && child.parentNode !== parent) child = child.parentNode;
  return child;
}

function updateText(node: Text, value: string) {
  const before = node.data;
  let first = 0;
  while (first < before.length && first < value.length && before[first] === value[first]) first++;
  let oldEnd = before.length;
  let newEnd = value.length;
  while (oldEnd > first && newEnd > first && before[oldEnd - 1] === value[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  node.replaceData(first, oldEnd - first, value.slice(first, newEnd));
}

function updateChildren(parent: Node, before: Block[], after: Node[]): Block[] {
  let first = 0;
  while (first < before.length && first < after.length && before[first].source.isEqualNode(after[first])) first++;
  let end = before.length;
  let nextEnd = after.length;
  while (end > first && nextEnd > first && before[end - 1].source.isEqualNode(after[nextEnd - 1])) {
    end--;
    nextEnd--;
  }

  const result = before.slice(0, first);
  const nextSibling = end < before.length ? directChild(parent, before[end].node) : null;
  for (let i = first; i < nextEnd; i++) {
    const source = after[i];
    const old = i < end ? before[i] : undefined;
    if (old && source.isEqualNode(old.source)) {
      result.push(old);
      continue;
    }
    const anchor = old ? directChild(parent, old.node) : null;
    if (old && anchor === old.node && anchor instanceof Text && source.nodeType === Node.TEXT_NODE && anchor.data === old.source.nodeValue) {
      updateText(anchor, source.nodeValue ?? '');
      result.push({ source, node: anchor });
      continue;
    }
    if (old?.children && anchor && old.source.cloneNode(false).isEqualNode(source.cloneNode(false))) {
      old.children = updateChildren(old.node, old.children, Array.from(source.childNodes));
      old.source = source;
      result.push(old);
      continue;
    }
    const node = source.cloneNode(true);
    if (anchor) parent.replaceChild(node, anchor);
    else parent.insertBefore(node, nextSibling);
    result.push(record(source, node));
  }
  for (let i = nextEnd; i < end; i++) {
    const anchor = directChild(parent, before[i].node);
    if (anchor) parent.removeChild(anchor);
  }
  return result.concat(before.slice(end));
}

export function reconnectReadingElement(root: Element, original: Element, capturedAt: number): boolean {
  if (root.contains(original)) return false;
  const previous = records.get(original);
  if (!previous || !original.isEqualNode(previous.source)) return false;
  let match: Block | undefined;
  for (const element of root.getElementsByTagName(original.localName)) {
    if (element.closest('.folio-markdown') !== root) continue;
    const block = records.get(element);
    if (!block?.created || block.created <= capturedAt || !previous.source.isEqualNode(block.source) || !element.isEqualNode(block.source)) continue;
    if (match) return false;
    match = block;
  }
  if (!match || !(match.node instanceof Element)) return false;
  match.node.replaceWith(original);
  match.node = original;
  match.children = previous.children;
  records.set(original, match);
  return true;
}

export function RegionMarkup({ innerHtmlProp, regionRef }: {
  innerHtmlProp: { __html: string }; regionRef: RefObject<HTMLDivElement | null>;
}) {
  const previous = useRef<Block[]>([]);
  useLayoutEffect(() => {
    const root = regionRef.current;
    if (!root) return;
    const template = root.ownerDocument.createElement('template');
    template.innerHTML = innerHtmlProp.__html;
    previous.current = updateChildren(root, previous.current, Array.from(template.content.childNodes));
  }, [innerHtmlProp, regionRef]);
  return <div className="folio-md-segment" ref={regionRef} />;
}
