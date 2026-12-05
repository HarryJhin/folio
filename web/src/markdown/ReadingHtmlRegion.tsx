import { memo, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { RegionMarkup } from './RegionMarkup';
import { EmbedView } from './EmbedView';
import { attachCodeBlockChrome, highlightCodeBlocks } from './codeBlocks';
import { applyCollapseState } from './collapsible';
import { renderMath } from './math';
import type { MarkdownPublicSite } from './publicSite';
import { applyTableFitState, applyTablePinState, measureWideTables } from './tableFit';

interface RegionProps {
  innerHtmlProp: { __html: string };
  collapsedSlugs: ReadonlySet<string>;
  tableScrollOverrides: ReadonlySet<number>;
  unpinnedTables: ReadonlySet<number>;
  codeCopy: boolean;
  live: boolean;
  pageId?: string;
  embedded?: { depth: number; chain: readonly string[] };
  publicSite?: MarkdownPublicSite;
}

export const ReadingHtmlRegion = memo(function ReadingHtmlRegion({
  innerHtmlProp, collapsedSlugs, tableScrollOverrides, unpinnedTables, codeCopy, live, pageId, embedded, publicSite,
}: RegionProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [hosts, setHosts] = useState<HTMLElement[]>([]);
  const { t } = useTranslation('markdown');

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const elements = Array.from(root.querySelectorAll<HTMLElement>('[data-folio-embed]'))
      .filter(el => el.closest('.folio-md-segment') === root);
    for (const el of elements) {
      if (!el.children.length) el.textContent = '';
    }
    setHosts(previous => previous.length === elements.length && previous.every((el, i) => el === elements[i]) ? previous : elements);
    void renderMath(root);
  }, [innerHtmlProp]);

  useEffect(() => {
    if (ref.current) applyCollapseState(ref.current, collapsedSlugs);
  }, [innerHtmlProp, collapsedSlugs]);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    attachCodeBlockChrome(root, codeCopy ? { copy: t('code.copy'), copied: t('code.copied') } : null);
    void highlightCodeBlocks(root);
  }, [innerHtmlProp, codeCopy, t]);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    measureWideTables(root);
    applyTableFitState(root, tableScrollOverrides, { switchToScroll: t('table.switchToScroll'), switchToFit: t('table.switchToFit') });
    applyTablePinState(root, unpinnedTables, { unpin: t('table.unpinScroll'), pin: t('table.pinScroll') });
  }, [innerHtmlProp, tableScrollOverrides, unpinnedTables, t]);

  return <>
    {live ? <RegionMarkup innerHtmlProp={innerHtmlProp} regionRef={ref} />
      : <div className="folio-md-segment" ref={ref} dangerouslySetInnerHTML={innerHtmlProp} />}
    {hosts.map((el, index) => createPortal(
      <EmbedView pageId={el.dataset.folioEmbed ?? ''} label={el.dataset.embedLabel ?? ''}
        fragment={el.dataset.embedFragment ?? null} depth={(embedded?.depth ?? 0) + 1}
        chain={embedded?.chain ?? (pageId ? [pageId] : [])} publicSite={publicSite} />,
      el, String(index),
    ))}
  </>;
});
