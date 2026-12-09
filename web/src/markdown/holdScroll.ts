const READER_MOVES = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
/** CodeMirror scrolls in the frame after a jump is asked for, and the event comes in the next one; the rest is slack. */
const OWN_SCROLL_FRAMES = 5;

/**
 * Keeps the place a jump went to: runs `scroll`, the same jump, again whenever `content` changes its size, until the
 * reader moves or the returned function is called. Pictures above the place load after the jump. The browser does not
 * always keep the place by itself after such a jump, and CodeMirror turns the browser's scroll anchoring off.
 *
 * A scroll that does not follow a jump is the reader's too: a screen reader scrolls without any input event. Frames are
 * counted and not time, because a long document can keep the page busy between a jump and its event.
 */
export function holdScroll(content: Element, scroll: () => void): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  let framesLeft = 0;
  let frame = 0;
  const countDown = () => {
    framesLeft -= 1;
    if (framesLeft > 0) frame = requestAnimationFrame(countDown);
  };
  const expectOwnScroll = () => {
    cancelAnimationFrame(frame);
    framesLeft = OWN_SCROLL_FRAMES;
    frame = requestAnimationFrame(countDown);
  };
  const observer = new ResizeObserver(() => {
    expectOwnScroll();
    scroll();
  });
  const onScroll = (event: Event) => {
    if (framesLeft === 0 && (event.target as Node).contains(content)) release();
  };
  const release = () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    window.removeEventListener('scroll', onScroll, true);
    for (const type of READER_MOVES) window.removeEventListener(type, release, true);
  };
  expectOwnScroll();
  observer.observe(content);
  window.addEventListener('scroll', onScroll, { capture: true, passive: true });
  for (const type of READER_MOVES) window.addEventListener(type, release, { capture: true, passive: true });
  return release;
}
