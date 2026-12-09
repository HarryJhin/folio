// @vitest-environment jsdom
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, expect, it, vi } from 'vitest';
import { measureOnContentResize } from './content-resize';
import { markdownEditorExtensions } from './markdown-setup';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

it('measures again when the text changes its height without an edit, until the editor is closed', () => {
  const watched = new Map<Element, () => void>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly nodes: Element[] = [];
      constructor(private readonly callback: () => void) {}
      observe(node: Element): void {
        this.nodes.push(node);
        watched.set(node, this.callback);
      }
      unobserve(): void {}
      disconnect(): void {
        for (const node of this.nodes) watched.delete(node);
      }
    },
  );
  const view = new EditorView({
    state: EditorState.create({ doc: '# Page\n\n![](picture.png)\n\n## Part', extensions: [markdownEditorExtensions()] }),
    parent: document.body,
  });
  const measure = vi.spyOn(view, 'requestMeasure');

  watched.get(view.contentDOM)?.();
  expect(measure).toHaveBeenCalledTimes(1);

  view.destroy();
  expect(watched.has(view.contentDOM)).toBe(false);
});

it('measures after a transaction that redraws nothing, so that the place it noted is not used for a later change in height', () => {
  const view = new EditorView({
    state: EditorState.create({ doc: '# Page\n\n## Part\n\n![](picture.png)', extensions: [measureOnContentResize] }),
    parent: document.body,
  });
  (view as unknown as { measure(): void }).measure();
  const measure = vi.spyOn(view, 'requestMeasure');

  view.dispatch({});
  expect(measure).toHaveBeenCalledTimes(1);

  view.destroy();
});
