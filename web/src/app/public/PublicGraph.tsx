/**
 * The public site's graph: the space's pages as the anonymous visitor sees them (GET /api/public/spaces/:slug/graph),
 * drawn by the app's GraphCanvas. Lazy chunk, like the app's GraphPage, so d3-force loads only when a site opens it.
 * A node opens its page on the site; on touch the first tap selects and a card offers to open it. The legend filters
 * the graph by group for this visit (nothing is saved).
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Maximize, Minus, Plus, Waypoints } from 'lucide-react';
import type { GraphNodeKind, PublicSiteInfo } from '@shared/contracts';
import { api } from '../api';
import { GraphCanvas, type GraphCanvasHandle } from '../graph/GraphCanvas';
import { GraphLegend, legendHighlight, overlayInsets } from '../graph/GraphLegend';
import { buildGraphView, isPageNode, type ViewNode } from '../graph/graphModel';
import { useGraphSettings } from '../graph/graphSettings';
import { PUBLIC_SITE_QUERY_KEY, blogQueryOptions, publicPageUrl } from './publicSite';
import '../i18n/register';

const iconButton =
  'flex h-8 w-8 items-center justify-center rounded-md border border-neutral-200 bg-white/90 text-neutral-600 shadow-sm hover:bg-neutral-50 hover:text-neutral-900 dark:border-neutral-800 dark:bg-neutral-900/90 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-neutral-50';

export function PublicGraph({ site }: { site: PublicSiteInfo }) {
  const { t } = useTranslation('app');
  const navigate = useNavigate();
  const [settings] = useGraphSettings(`public:${site.space}`);
  const [selected, setSelected] = useState<ViewNode | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const canvasRef = useRef<GraphCanvasHandle>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const legendRef = useRef<HTMLDivElement>(null);
  const fitInsets = useCallback(() => overlayInsets(overlayRef.current, legendRef.current), []);

  const { data: graph, error, isLoading, isFetching } = useQuery({
    queryKey: [PUBLIC_SITE_QUERY_KEY, site.space, 'graph'],
    queryFn: () => api.getPublicGraph(site.space),
    staleTime: 60_000,
    ...blogQueryOptions(site),
    retry: false,
  });

  const data = site.postSlugs && (error || isFetching) ? undefined : graph;
  const view = useMemo(
    () =>
      data
        ? buildGraphView(data, { ...settings, search: filter ?? '' }, data.center, {
            kind: (k: GraphNodeKind) => t(`graph.kinds.${k}`),
            rootFolder: t('graph.groups.rootFolder'),
            otherSpace: t('graph.groups.otherSpace'),
          })
        : { nodes: [], links: [], legend: [] },
    [data, settings, filter, t],
  );
  const highlight = useMemo(() => legendHighlight(view.nodes, highlighted), [view.nodes, highlighted]);

  const open = (node: ViewNode) => {
    if (isPageNode(node)) navigate(publicPageUrl(site, node.id));
    else setSelected(node);
  };

  const pageCount = view.nodes.filter(isPageNode).length;
  const linkCount = view.links.filter((l) => !l.tree).length;

  return (
    <div data-folio-site-part="graph" className="relative h-full min-h-[320px] w-full overflow-hidden bg-neutral-50/60 dark:bg-neutral-950">
      {data && (
        <GraphCanvas
          nodes={view.nodes}
          links={view.links}
          settings={settings}
          onOpen={open}
          onSelect={setSelected}
          selectedId={selected?.id ?? null}
          highlight={highlight}
          fitInsets={fitInsets}
          ariaLabel={t('graph.aria', { nodes: view.nodes.length, links: view.links.length })}
          handleRef={canvasRef}
        />
      )}

      <div ref={overlayRef} className="pointer-events-none absolute left-3 top-3 flex max-w-[calc(100%-8rem)] flex-col gap-1 sm:max-w-md">
        <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-lg border border-neutral-200 bg-white/90 px-2.5 py-1.5 text-xs text-neutral-600 shadow-sm backdrop-blur dark:border-neutral-800 dark:bg-neutral-900/90 dark:text-neutral-300">
          <Waypoints size={14} className="shrink-0 text-indigo-500" aria-hidden="true" />
          <span className="font-medium text-neutral-800 dark:text-neutral-100">{t('graph.title')}</span>
          {data && <span className="tabular-nums text-neutral-400">{t('graph.counts', { pages: pageCount, links: linkCount })}</span>}
        </div>
        {data?.truncated && (
          <div role="status" className="pointer-events-auto rounded-lg border border-amber-300 bg-amber-50/95 px-2.5 py-1.5 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/90 dark:text-amber-200">
            {t('publicSite.graphTruncated', { shown: data.limit, total: data.totalPages })}
          </div>
        )}
        {isLoading && <div className="pointer-events-auto text-xs text-neutral-400">{t('ui.loading')}</div>}
        {error && (
          <div role="alert" className="pointer-events-auto rounded-lg border border-red-300 bg-red-50 px-2.5 py-1.5 text-xs text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
            {t('graph.error')}
          </div>
        )}
        {data && view.nodes.length === 0 && <div className="pointer-events-auto text-xs text-neutral-500">{t('publicSite.empty')}</div>}
      </div>

      <div className="pointer-events-auto absolute right-3 top-3 flex gap-1">
        <button type="button" className={iconButton} onClick={() => canvasRef.current?.zoomBy(1.3)} aria-label={t('graph.zoomIn')} title={t('graph.zoomIn')}>
          <Plus size={15} />
        </button>
        <button type="button" className={iconButton} onClick={() => canvasRef.current?.zoomBy(1 / 1.3)} aria-label={t('graph.zoomOut')} title={t('graph.zoomOut')}>
          <Minus size={15} />
        </button>
        <button type="button" className={iconButton} onClick={() => canvasRef.current?.fit()} aria-label={t('graph.fit')} title={t('graph.fit')}>
          <Maximize size={15} />
        </button>
      </div>

      <GraphLegend
        entries={view.legend}
        activeQuery={filter}
        onToggle={(entry, active) => {
          canvasRef.current?.refit();
          setSelected(null);
          setHighlighted(null);
          setFilter(active ? null : (entry.query ?? null));
        }}
        onHighlight={setHighlighted}
        describe={(entry) => t('graph.legendFilter', { query: entry.label })}
        legendRef={legendRef}
      />

      {selected && isPageNode(selected) && (!site.postSlugs || view.nodes.some((node) => node.id === selected.id)) && (
        <div className="absolute inset-x-3 bottom-12 mx-auto flex max-w-sm items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm shadow-lg dark:border-neutral-800 dark:bg-neutral-900">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: selected.color }} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-neutral-800 dark:text-neutral-100">{selected.title}</span>
          <button type="button" onClick={() => open(selected)} className="shrink-0 rounded bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-500">
            {t('graph.open')}
          </button>
        </div>
      )}
    </div>
  );
}
