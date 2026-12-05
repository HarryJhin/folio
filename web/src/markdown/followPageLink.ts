import type { PageMeta } from '@shared/contracts';
import { requestSearch } from './searchEvent';
import { t } from './i18n/register';
import type { MarkdownPublicSite } from './publicSite';

interface PageLinkContext {
  space: string;
  shareToken?: string;
  publicSite?: MarkdownPublicSite;
  navigate: (url: string) => void;
  showHint: (message: string) => void;
}

export function followPageLink(anchor: HTMLAnchorElement, context: PageLinkContext): boolean {
  const { navigate, publicSite, shareToken, showHint, space } = context;
  const route = anchor.dataset.folioNav;
  if (route) {
    navigate(route);
    return true;
  }
  const path = anchor.dataset.folioLink;
  if (!path) return false;
  const fileFallback = anchor.hasAttribute('data-folio-file');
  if (shareToken && fileFallback) return false;
  if (shareToken) {
    showHint(t('link.shareUnavailable'));
    return true;
  }

  const href = anchor.href;
  const hash = anchor.hash;
  async function open(targetPath: string) {
    try {
      if (publicSite) {
        navigate(publicSite.pageUrl(await publicSite.resolvePath(targetPath)) + hash);
      } else {
        const response = await fetch(`/api/resolve?space=${encodeURIComponent(space)}&path=${encodeURIComponent(targetPath)}`);
        if (!response.ok) throw new Error('unresolved');
        const meta = (await response.json()) as PageMeta;
        navigate(`/s/${encodeURIComponent(meta.space)}/p/${encodeURIComponent(meta.id)}${hash}`);
      }
    } catch {
      if (fileFallback) window.open(href, '_blank', 'noopener,noreferrer');
      else showHint(t('link.notFound', { path }));
    }
  }
  void open(path);
  return true;
}

export function followWikilink(target: Element, scroll: (fragment: string) => void, offer: (name: string) => void): boolean {
  const link = target.closest<HTMLElement>('a[data-folio-tag], a[data-wikilink-self], [data-wikilink-state]');
  if (!link) return false;
  if (link.dataset.folioTag) requestSearch(`tag:${link.dataset.folioTag}`);
  else if (link.dataset.wikilinkSelf) scroll(link.dataset.wikilinkSelf);
  else if (link.dataset.wikilinkState === 'unresolved') offer(link.dataset.wikilink ?? '');
  else return link.dataset.wikilinkState === 'pending';
  return true;
}
