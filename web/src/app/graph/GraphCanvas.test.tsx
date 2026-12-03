// @vitest-environment jsdom
/**
 * A set of nodes the canvas has placed none of before is new: it fades in (a first set and a set of other nodes do, a
 * set that comes back when a search that hid every node is cleared does not), and it is fitted even when the viewer
 * had zoomed in on the graph before it. jsdom has no 2D context: the fade is the canvas element's opacity, and the
 * camera is read from a stub context.
 */
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { GraphCanvas, type GraphCanvasHandle } from './GraphCanvas';
import { DEFAULT_GRAPH_SETTINGS, type ViewNode } from './graphModel';

const node = (id: string): ViewNode => ({ id, title: id, kind: 'doc', color: '#888888', radius: 4, degree: 0, isCenter: false });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('GraphCanvas fade-in', () => {
  it('fades in a set none of whose nodes it placed before, and not a set that comes back after every node was hidden', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const props = { links: [], settings: DEFAULT_GRAPH_SETTINGS, onOpen: () => {}, ariaLabel: 'Graph' };
    const pages = [node('a'), node('b'), node('c')];
    const { container, rerender } = render(<GraphCanvas {...props} nodes={pages} />);
    const canvas = container.querySelector('canvas')!;
    expect(canvas.style.opacity).toBe('0');

    canvas.style.opacity = '1';
    rerender(<GraphCanvas {...props} nodes={[]} />);
    rerender(<GraphCanvas {...props} nodes={[...pages]} />);
    expect(canvas.style.opacity).toBe('1');

    rerender(<GraphCanvas {...props} nodes={[node('x'), node('y')]} />);
    expect(canvas.style.opacity).toBe('0');
  });
});

describe('GraphCanvas camera', () => {
  it('fits a new set even when the viewer had zoomed in on the graph before it', async () => {
    const zooms: number[] = [];
    let cleared = false;
    const context = new Proxy(
      {},
      {
        get: (_, key) => {
          if (key === 'measureText') return () => ({ width: 10 });
          if (key === 'clearRect') return () => (cleared = true);
          if (key === 'setTransform')
            return (scale: number) => {
              if (cleared) zooms.push(scale);
              cleared = false;
            };
          return () => {};
        },
        set: () => true,
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300, toJSON: () => ({}) });
    const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const handle = createRef<GraphCanvasHandle>();
    const props = { links: [], settings: DEFAULT_GRAPH_SETTINGS, onOpen: () => {}, ariaLabel: 'Graph', handleRef: handle };
    const { rerender } = render(<GraphCanvas {...props} nodes={[node('a'), node('b'), node('c')]} />);
    await wait(300);
    const fitted = zooms.at(-1)!;

    act(() => handle.current!.zoomBy(4));
    await wait(500);
    const zoomed = zooms.at(-1)!;
    expect(zoomed).toBeGreaterThan(fitted * 2);

    rerender(<GraphCanvas {...props} nodes={[node('x'), node('y'), node('z')]} />);
    await wait(300);
    expect(zooms.at(-1)!).toBeLessThan(zoomed / 2);
  });
});
