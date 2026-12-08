/**
 * A ```base block of a document, rendered in place: the same view a `.base`
 * page shows, run for the reader (POST /api/spaces/:space/base/preview, `this`
 * = the document). Read-only — the block's YAML is edited as text in the
 * editor; the pages' values are edited on a base page or in the pages.
 *
 * On a public site the anonymous routes run it instead: the block of the page
 * `pageId`, or the `.base` page `pageId` itself. They answer BASE_DEFAULT_LIMIT
 * rows at most, so "Show more" stops there.
 */
import { useEffect, useState } from 'react';
import { BASE_DEFAULT_LIMIT, type BaseQueryResponse } from '@shared/bases/types';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Database } from 'lucide-react';
import { api } from '../app/api';
import { BaseResults, type PageHref } from './BaseResults';
import { ViewTypeIcon } from './BasePageView';
import './i18n/register';

export interface BaseEmbedProps {
  source: string;
  space: string;
  /** The document the block is in (`this`). */
  pageId?: string;
  pageHref?: PageHref;
  /** Links as plain anchors (the live editor's widget lives outside the app's router). */
  plainLinks?: boolean;
  /** 'publicBlock': the ```base block `source` of the public page `pageId`; 'publicPage': the public `.base` page `pageId` (no `source`). */
  run?: 'preview' | 'publicBlock' | 'publicPage';
  shareToken?: string;
  blog?: boolean;
}

async function runView(run: BaseEmbedProps['run'], space: string, source: string, pageId: string | undefined, window: { view?: string; limit: number }, shareToken?: string) {
  if (shareToken !== undefined) {
    if (!pageId) throw new Error('A shared base requires a page id');
    return api.sharedBasePage(shareToken, pageId, window);
  }
  if (run === 'publicPage' && pageId) return api.publicBasePage(space, pageId, window);
  if (run === 'publicBlock' && pageId) return api.publicBaseBlock(space, pageId, { source, ...window });
  return api.previewBase(space, { source, pageId, ...window });
}

const EMBED_ROWS = 50;

export default function BaseEmbed({ source, space, pageId, pageHref, plainLinks, shareToken, blog, run = 'preview' }: BaseEmbedProps) {
  const { t } = useTranslation('bases');
  const maxRows = run === 'preview' && !shareToken ? Infinity : BASE_DEFAULT_LIMIT;
  const [view, setView] = useState<string | undefined>(undefined);
  const [limit, setLimit] = useState(EMBED_ROWS);
  // Plain fetch, not react-query: the live editor mounts this in its own React root, outside the app's providers.
  const [state, setState] = useState<{ data?: BaseQueryResponse; loading: boolean; failed: boolean }>({ loading: true, failed: false });
  useEffect(() => {
    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true, failed: false }));
    runView(run, space, source, pageId, { view, limit }, shareToken).then(
      (data) => !cancelled && setState({ data, loading: false, failed: false }),
      () => !cancelled && setState((prev) => ({ ...prev, loading: false, failed: true })),
    );
    return () => {
      cancelled = true;
    };
  }, [run, space, pageId, source, view, limit, shareToken]);
  const data = (blog || shareToken) && (state.loading || state.failed) ? undefined : state.data;
  const query = { isLoading: state.loading && !data, isError: state.failed };
  const href: PageHref = pageHref ?? ((id) => `/s/${space}/p/${id}`);
  return (
    <div className="folio-base-embed not-prose my-3 rounded-lg border border-neutral-200 p-2 dark:border-neutral-700" data-testid="base-embed">
      <div className="mb-2 flex flex-wrap items-center gap-1 text-xs text-neutral-500 dark:text-neutral-400">
        <Database size={13} aria-hidden="true" />
        {data && data.views.length > 1
          ? data.views.map((v) => (
              <button
                key={v.name}
                type="button"
                onClick={() => setView(v.name)}
                aria-pressed={v.name === data.view}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${v.name === data.view ? 'bg-neutral-100 font-medium text-neutral-800 dark:bg-neutral-800 dark:text-neutral-100' : 'hover:bg-neutral-50 dark:hover:bg-neutral-800/60'}`}
              >
                <ViewTypeIcon type={v.type} size={12} />
                {v.name}
              </button>
            ))
          : <span>{data?.view ?? t('embed.title')}</span>}
        {data && !data.error && <span className="ml-auto">{t('results', { count: data.total })}</span>}
      </div>
      {query.isLoading && <p className="p-2 text-sm text-neutral-400">{t('loading')}</p>}
      {query.isError && <p className="p-2 text-sm text-red-600 dark:text-red-400">{t('loadFailed')}</p>}
      {data?.error && (
        <p role="alert" className="flex items-start gap-1 p-2 text-sm text-red-700 dark:text-red-300">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            {data.error.message}
            {data.error.line ? ` (${t('error.line', { line: data.error.line })})` : ''}
          </span>
        </p>
      )}
      {data && !data.error && (
        <>
          {data.unsupportedType && <p className="mb-1 text-xs text-amber-700 dark:text-amber-300">{t('notSupportedType', { type: data.unsupportedType })}</p>}
          <BaseResults response={data} space={space} pageHref={href} compact plainLinks={plainLinks} />
          {data.rows.length < data.total && limit < maxRows && (
            <button type="button" onClick={() => setLimit((l) => Math.min(l + EMBED_ROWS, maxRows))} className="mt-2 text-xs text-blue-600 hover:underline dark:text-blue-400">
              {t('loadMore', { shown: data.rows.length, total: data.total })}
            </button>
          )}
        </>
      )}
    </div>
  );
}
