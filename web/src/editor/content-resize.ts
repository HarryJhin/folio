import { ViewPlugin } from '@codemirror/view';

/**
 * Keeps the text on screen in place when something changes its height after it was drawn: a picture that loads, a
 * preview that fills. CodeMirror turns the browser's scroll anchoring off and corrects the scroll position only when it
 * measures, and it does not see such a change by itself.
 *
 * A transaction notes the line to keep in place, or "the bottom" when the editor is scrolled to the end, and CodeMirror
 * uses that note at its next measure. A transaction that redraws nothing asks for no measure, so the note would wait
 * for the next change in height: a picture that loads below the end would then scroll the editor to its new bottom.
 */
export const measureOnContentResize = ViewPlugin.define((view) => {
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => view.requestMeasure());
  observer?.observe(view.contentDOM);
  return {
    update: (update) => {
      if (update.transactions.length) view.requestMeasure();
    },
    destroy: () => observer?.disconnect(),
  };
});
