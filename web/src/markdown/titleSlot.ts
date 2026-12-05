/**
 * Reading mode: put `host` right after the H1 that opens the rendered page, or at the top of the page when it does
 * not open with one (or has not rendered yet). Idempotent; returns whether it moved anything.
 */
export function placeTitleSlot(prose: HTMLElement, host: HTMLElement): boolean {
  const root = prose.querySelector<HTMLElement>('.folio-markdown');
  if (!root) {
    if (prose.firstChild === host) return false;
    prose.prepend(host);
    return true;
  }
  let lead = root.firstElementChild;
  if (lead === host) lead = host.nextElementSibling;
  // A text segment (`.folio-md-segment`) opening with the H1: the slot goes right after it, inside the segment.
  const heading = lead?.firstElementChild?.tagName === 'H1' ? lead.firstElementChild : lead?.tagName === 'H1' ? lead : null;
  if (heading) {
    if (heading.nextSibling === host) return false;
    heading.after(host);
    return true;
  }
  if (root.firstChild === host) return false;
  root.prepend(host);
  return true;
}

/** Keeps `host` in place under the title while the reading page renders and re-renders. */
export function keepTitleSlot(prose: HTMLElement, host: HTMLElement): () => void {
  placeTitleSlot(prose, host);
  if (typeof MutationObserver === 'undefined') return () => undefined;
  const observer = new MutationObserver((records) => {
    // What changes inside the slot (the properties themselves) is not the page moving under it.
    if (records.every((record) => host.contains(record.target))) return;
    placeTitleSlot(prose, host);
  });
  observer.observe(prose, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    host.remove();
  };
}

/** Reading mode: put `host` after the last block of the rendered page. Idempotent; returns whether it moved anything. */
export function placeEndSlot(prose: HTMLElement, host: HTMLElement): boolean {
  const root = prose.querySelector<HTMLElement>('.folio-markdown') ?? prose;
  if (root.lastChild === host) return false;
  root.append(host);
  return true;
}

/** Keeps `host` at the end of the reading page while it renders and re-renders. */
export function keepEndSlot(prose: HTMLElement, host: HTMLElement): () => void {
  placeEndSlot(prose, host);
  if (typeof MutationObserver === 'undefined') return () => undefined;
  const observer = new MutationObserver((records) => {
    if (records.every((record) => host.contains(record.target))) return;
    placeEndSlot(prose, host);
  });
  observer.observe(prose, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    host.remove();
  };
}
