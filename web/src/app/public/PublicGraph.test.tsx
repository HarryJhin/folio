// @vitest-environment jsdom
/**
 * A public site's graph: its legend filters the graph by group, as the app's legend does, and pointing at an entry
 * brings that group forward. The canvas needs a real 2D context; what the host hands it is under test.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import i18next from 'i18next';
import type { GraphResponse, PublicSiteInfo } from '@shared/contracts';

interface CanvasProps {
  nodes: Array<{ id: string; color: string }>;
  highlight?: ReadonlySet<string> | null;
}
const canvasSpy = vi.fn();
vi.mock('../graph/GraphCanvas', () => ({
  GraphCanvas: (props: CanvasProps) => {
    canvasSpy(props);
    return <div data-testid="graph-canvas">{props.nodes.map((n) => n.id).join(',')}</div>;
  },
}));

const page = (id: string, path: string, title: string) => ({ id, title, path, kind: 'doc' as const, degree: 0 });
const GRAPH: GraphResponse = {
  nodes: [
    page('home', 'index.md', 'Home'),
    page('guides', 'guides.md', 'Guides'),
    page('g1', 'guides/one.md', 'One'),
    page('g2', 'guides/two.md', 'Two'),
    page('recipes', 'recipes.md', 'Recipes'),
    page('r1', 'recipes/soup.md', 'Soup'),
  ],
  edges: [
    { source: 'home', target: 'guides', count: 1 },
    { source: 'home', target: 'recipes', count: 1 },
    { source: 'guides', target: 'g1', count: 1 },
    { source: 'guides', target: 'g2', count: 1 },
    { source: 'recipes', target: 'r1', count: 1 },
  ],
  totalPages: 6,
  truncated: false,
  limit: 2000,
};
const getPublicGraph = vi.fn(() => Promise.resolve(GRAPH));
vi.mock('../api', () => ({ api: { getPublicGraph: () => getPublicGraph() } }));

const { PublicGraph } = await import('./PublicGraph');

const SITE = { space: 'kitchen', name: 'Kitchen', mode: 'path' } as PublicSiteInfo;

beforeAll(async () => {
  await i18next.changeLanguage('en');
});

afterEach(() => {
  cleanup();
  canvasSpy.mockClear();
  getPublicGraph.mockClear();
  localStorage.clear();
});

const lastCanvas = () => canvasSpy.mock.calls.at(-1)![0] as CanvasProps;
const colourOf = (id: string) => lastCanvas().nodes.find((n) => n.id === id)?.color;

describe('PublicGraph legend', () => {
  it('fetches the current public graph even if a blog graph was just cached', async () => {
    const client = new QueryClient();
    client.setQueryData(['public-site', SITE.space, 'graph'], { ...GRAPH, nodes: [], links: [] });
    render(<QueryClientProvider client={client}><MemoryRouter><PublicGraph site={{ ...SITE, postSlugs: {} }} /></MemoryRouter></QueryClientProvider>);
    await waitFor(() => expect(screen.getByTestId('graph-canvas').textContent).toContain('guides'));
    expect(getPublicGraph).toHaveBeenCalledTimes(1);
  });

  it('shows one group at a time with its folder page and its colour, brings a group forward under the pointer, and shows everything again', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <PublicGraph site={SITE} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('graph-canvas').textContent).toBe('home,guides,g1,g2,recipes,r1'));
    const guidesColour = colourOf('g1');
    expect(colourOf('guides')).toBe(guidesColour);

    const chip = () => screen.getByRole('button', { name: /Guides/ });
    expect(within(chip()).getByText('3')).toBeTruthy();
    expect(chip().getAttribute('aria-pressed')).toBe('false');
    expect((screen.getByRole('button', { name: /Space root/ }) as HTMLButtonElement).disabled).toBe(true); // the root has no filter

    fireEvent.pointerEnter(chip());
    expect([...(lastCanvas().highlight ?? [])].sort()).toEqual(['g1', 'g2', 'guides']);
    fireEvent.pointerLeave(chip());
    expect(lastCanvas().highlight).toBeNull();

    fireEvent.click(chip());
    expect(screen.getByTestId('graph-canvas').textContent).toBe('guides,g1,g2');
    expect(colourOf('g1')).toBe(guidesColour);
    expect(screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent)).toEqual(['Guides3']);
    expect(screen.queryByRole('button', { name: /Recipes/ })).toBeNull();

    fireEvent.click(chip());
    expect(screen.getByTestId('graph-canvas').textContent).toBe('home,guides,g1,g2,recipes,r1');
    expect(screen.getByRole('button', { name: /Recipes/ })).toBeTruthy();
  });
});
