import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, type LucideIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { PageDoc } from '@shared/contracts';
import { toUiLanguage } from '../../i18n/languages';

type Series = NonNullable<PageDoc['publicSeries']>;

/** Whether the visitor last left a series list open: the next page with a series, of any parent, opens it the same way. */
let listOpen = false;

interface PublicSeriesProps {
  series: Series;
  pageId: string;
  pageUrl: (pageId: string) => string;
  lang: string | null;
}

export function PublicSeries({ series, pageId, pageUrl, lang }: PublicSeriesProps) {
  const { t } = useTranslation('app', { lng: toUiLanguage(lang) ?? undefined });
  const [open, setOpen] = useState(listOpen);
  const listId = useId();
  const index = series.pages.findIndex((page) => page.id === pageId);
  if (index < 0) return null;

  const step = (page: Series['pages'][number] | undefined, label: string, Icon: LucideIcon) => page
    ? <Link className="folio-post-series-step" to={pageUrl(page.id)} aria-label={t(label, { title: page.title })} title={page.title}>
      <Icon size={16} aria-hidden="true" />
    </Link>
    : <span className="folio-post-series-step" aria-hidden="true"><Icon size={16} /></span>;

  return (
    <nav className="folio-post-series" aria-label={t('publicSite.series')}>
      <Link className="folio-post-series-name" to={pageUrl(series.parent.id)}>{series.parent.title}</Link>
      <ol id={listId} hidden={!open}>
        {series.pages.map((page) => <li key={page.id}>
          <Link to={pageUrl(page.id)} aria-current={page.id === pageId ? 'page' : undefined}>{page.title}</Link>
        </li>)}
      </ol>
      <div className="folio-post-series-bar">
        <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => {
          listOpen = !open;
          setOpen(!open);
        }}><svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d={open ? 'M7 14l5-5 5 5z' : 'M7 10l5 5 5-5z'} /></svg>{open ? t('publicSite.seriesHideList') : t('publicSite.seriesShowList')}</button>
        <span className="folio-post-series-count">{index + 1}/{series.pages.length}</span>
        {step(series.pages[index - 1], 'publicSite.seriesPrevious', ChevronLeft)}
        {step(series.pages[index + 1], 'publicSite.seriesNext', ChevronRight)}
      </div>
    </nav>
  );
}

/** The end of a page in a series: a card for the page before it and one for the page after it, where there is one, each with its title. */
export function PublicSeriesLinks({ series, pageId, pageUrl, lang }: PublicSeriesProps) {
  const { t } = useTranslation('app', { lng: toUiLanguage(lang) ?? undefined });
  const index = series.pages.findIndex((page) => page.id === pageId);
  if (index < 0) return null;

  const card = (page: Series['pages'][number] | undefined, side: 'previous' | 'next', label: string, Icon: LucideIcon) => page &&
    <Link className="folio-post-series-card" data-side={side} to={pageUrl(page.id)}>
      <span className="folio-post-series-card-arrow" aria-hidden="true"><Icon size={18} /></span>
      <div className="folio-post-series-card-text">
        <span className="folio-post-series-card-label">{t(label)}</span>{' '}
        <h3 className="folio-post-series-card-title">{page.title}</h3>
      </div>
    </Link>;

  return (
    <div className="folio-post-series-cards">
      <div>{card(series.pages[index - 1], 'previous', 'publicSite.seriesPreviousPost', ArrowLeft)}</div>
      <div>{card(series.pages[index + 1], 'next', 'publicSite.seriesNextPost', ArrowRight)}</div>
    </div>
  );
}
