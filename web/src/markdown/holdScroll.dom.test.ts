// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { holdScroll } from './holdScroll';

let grow: () => void;
const queued = new Map<number, () => void>();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance'] });
  queued.clear();
  let id = 0;
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => { queued.set(++id, run); return id; });
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => queued.delete(handle));
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { grow = callback; }
    observe() {}
    disconnect() { grow = () => {}; }
  });
  document.body.innerHTML = '<nav></nav><main><article></article></main>';
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const scrolled = (selector: string) => document.querySelector(selector)!.dispatchEvent(new Event('scroll'));
const article = () => document.querySelector('article')!;

function frames(count: number) {
  for (let i = 0; i < count; i++) {
    vi.advanceTimersByTime(16);
    const run = [...queued.values()];
    queued.clear();
    for (const callback of run) callback();
  }
}

it('tells a scroll by other means than a wheel, touch or key from its own and from another scroller', () => {
  const scroll = vi.fn();
  holdScroll(article(), scroll);

  frames(60);
  grow();
  frames(2);
  scrolled('main');
  frames(60);
  scrolled('nav');
  grow();
  expect(scroll).toHaveBeenCalledTimes(2);

  frames(60);
  scrolled('main');
  grow();
  expect(scroll).toHaveBeenCalledTimes(2);
});

it('knows its own scroll when the page was busy before it', () => {
  const scroll = vi.fn(() => { vi.advanceTimersByTime(2000); });
  holdScroll(article(), scroll);
  grow();
  frames(1);
  vi.advanceTimersByTime(2000);
  scrolled('main');
  grow();
  expect(scroll).toHaveBeenCalledTimes(2);
});
