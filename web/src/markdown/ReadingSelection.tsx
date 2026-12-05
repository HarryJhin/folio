import { Component, type ReactNode, type RefObject } from 'react';
import { readingGeneration, reconnectReadingElement } from './RegionMarkup';

interface Props { root: RefObject<HTMLDivElement | null>; enabled: boolean; children: ReactNode }

function textBlock(node: Node | null): Element | undefined {
  const element = node instanceof Element ? node : node?.parentElement;
  return element?.closest('p, th, td, li, h1, h2, h3, h4, h5, h6') ?? undefined;
}

function capture(root: HTMLElement | null) {
  if (!root) return null;
  const focused = root.ownerDocument.activeElement;
  const focus = focused instanceof HTMLElement && focused.closest('.folio-markdown') === root ? focused : undefined;
  const selection = root.ownerDocument.getSelection();
  const range = selection?.anchorNode && selection.focusNode && root.contains(selection.anchorNode) && root.contains(selection.focusNode)
    ? { anchor: selection.anchorNode, start: selection.anchorOffset, focus: selection.focusNode, end: selection.focusOffset }
    : undefined;
  if (!focus && !range) return null;
  return { focus, range, generation: readingGeneration() };
}

export class ReadingSelection extends Component<Props, object, ReturnType<typeof capture>> {
  getSnapshotBeforeUpdate() {
    return this.props.enabled ? capture(this.props.root.current) : null;
  }

  componentDidUpdate(_previous: Props, _state: object, position?: ReturnType<typeof capture>) {
    const root = this.props.root.current;
    if (!root || !position) return;
    const { focus, range } = position;
    const targets = new Set([textBlock(focus ?? null), textBlock(range?.anchor ?? null), textBlock(range?.focus ?? null), focus]);
    let moved = false;
    for (const target of targets) {
      if (target && reconnectReadingElement(root, target, position.generation)) moved = true;
    }
    if (!moved) return;
    if (focus && root.contains(focus)) focus.focus({ preventScroll: true });
    if (range && root.contains(range.anchor) && root.contains(range.focus)) {
      const length = (node: Node) => node.nodeValue?.length ?? node.childNodes.length;
      root.ownerDocument.getSelection()?.setBaseAndExtent(
        range.anchor, Math.min(range.start, length(range.anchor)), range.focus, Math.min(range.end, length(range.focus)),
      );
    }
  }

  render() { return this.props.children; }
}
