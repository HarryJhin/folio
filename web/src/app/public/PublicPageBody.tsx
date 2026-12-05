import { attachmentUrl } from '@shared/attachmentUrls';
import { lazy, Suspense, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { officeFormat, type PageDoc, type PublicSiteInfo } from '@shared/contracts';
import { Markdown } from '../../markdown';
import type { MarkdownPublicSite } from '../../markdown';
import { api } from '../api';
import { PublicPost } from './PublicPost';
import { StaticBoardView } from '../routes/StaticBoardView';
import { TablePageView } from '../routes/TablePageView';
import { FormPageView } from '../routes/FormPageView';
import { PdfView } from '../routes/PdfView';
import { OfficeView } from '../routes/OfficeView';
import { CanvasPane } from '../../canvas';
import { ArtifactView } from '../../artifact/ArtifactView';
import { publicFileUrl, publicHomeUrl, publicPageUrl } from './publicSite';
import '../i18n/register';

const BaseEmbed = lazy(() => import('../../bases/BaseEmbed'));

/**
 * What <Markdown> needs to render a page of this site. Memoized on the site's identity: Markdown
 * re-renders its whole document when this object changes, so it must stay the same object for
 * the life of the page.
 */
export function useMarkdownPublicSite(site: PublicSiteInfo): MarkdownPublicSite {
  const { space, mode, instanceUrl, postSlugs } = site;
  return useMemo(() => {
    const ref = { space, mode, postSlugs };
    return {
      space,
      blog: postSlugs !== undefined,
      pageUrl: (pageId: string) => publicPageUrl(ref, pageId),
      homeUrl: publicHomeUrl(ref),
      resolvePath: async (path: string) => (await api.resolvePublicPath(space, path)).id,
      instanceUrl,
    };
  }, [space, mode, instanceUrl, postSlugs]);
}

export interface PublicPageBodyProps {
  site: PublicSiteInfo;
  page: PageDoc;
}

/**
 * One page of a public site, by kind, built from the same leaf components the share view uses
 * (never Shell/Sidebar/Header — those need a session). Always read-only:
 *   doc    <Markdown> with the `publicSite` option (relative links, images and Folio URLs resolve
 *          to the site; no backlinks, mentions, page tree or form embeds)
 *   table  the live grid as a viewer — the collab socket admits an anonymous viewer of a public
 *          page on its own, so no extra connection parameter
 *   board  the stored SVG, static
 *   form   the form, with sending disabled (that needs a session or a share link)
 *   pdf / office  the file itself from `/files/<space>/<path>`
 *   canvas the Obsidian canvas, read-only; file cards open the site's own pages (only public ones resolve)
 *   base   the base's view over the public pages (GET /api/public/spaces/:slug/pages/:id/base)
 */
export function PublicPageBody({ site, page }: PublicPageBodyProps) {
  const { t } = useTranslation('app');
  const markdownSite = useMarkdownPublicSite(site);

  if (page.kind === 'table') {
    return (
      <div className="h-full w-full">
        <TablePageView space={page.space} pageId={page.id} role="viewer" collabParams={{ publicSite: site.space }} />
      </div>
    );
  }

  if (page.kind === 'form') {
    return (
      <div className="mx-auto w-full max-w-xl">
        <p className="mx-6 mt-6 rounded-md bg-neutral-100 px-3 py-2 text-xs text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400">
          {t('publicSite.formReadOnly')}
        </p>
        <FormPageView pageId={page.id} markdown={page.markdown ?? ''} choices={page.formChoices} canEdit={false} submitDisabled />
      </div>
    );
  }

  if (page.kind === 'board') {
    return <StaticBoardView svg={page.svg} title={page.title} />;
  }

  if (page.kind === 'pdf') {
    return (
      <div className="h-full">
        <PdfView pageId={page.id} title={page.title} version={page.updatedAt} src={publicFileUrl(page.space, page.path)} />
      </div>
    );
  }

  if (page.kind === 'base') {
    return (
      <div className="mx-auto w-full max-w-5xl px-6 py-8">
        <h1 className="mb-4 text-2xl font-semibold text-neutral-900 dark:text-neutral-100">{page.title}</h1>
        <Suspense fallback={null}>
          <BaseEmbed source="" space={page.space} pageId={page.id} run="publicPage" pageHref={markdownSite.pageUrl} blog={markdownSite.blog} />
        </Suspense>
      </div>
    );
  }

  if (page.kind === 'canvas' && page.canvas) {
    return (
      <div className="h-[calc(100dvh-4rem)] min-h-[24rem]">
        <CanvasPane
          payload={page.canvas}
          pageId={page.id}
          space={page.space}
          pagePath={page.path}
          publicSite={markdownSite}
          pageHref={(id) => markdownSite.pageUrl(id)}
          fileUrl={(p) => publicFileUrl(page.space, p)}
          pdfUrl={(_id, p) => publicFileUrl(page.space, p)}
        />
      </div>
    );
  }

  if (page.kind === 'artifact' && page.artifact) {
    // The sandboxed page itself; the state a visitor saves stays in this browser, and there is no Download/Replace without a session.
    return (
      <div className="h-full min-h-[30rem]">
        <ArtifactView payload={page.artifact} pageId={page.id} title={page.title} version={page.updatedAt} allowServerState={false} />
      </div>
    );
  }

  if (page.kind === 'office') {
    return (
      <div className="h-full">
        <OfficeView
          pageId={page.id}
          title={page.title}
          format={officeFormat(page.path) ?? 'docx'}
          version={page.updatedAt}
          src={publicFileUrl(page.space, page.path)}
        />
      </div>
    );
  }

  const body = <Markdown markdown={page.markdown ?? ''} space={page.space} pagePath={page.path} pageId={page.id} publicSite={markdownSite} />;
  return (
    <>
      {page.cover && <img src={attachmentUrl(page.cover, { space: page.space, pageId: page.id, publicSite: site, origin: globalThis.location?.origin })} alt="" className="h-40 w-full object-cover sm:h-52" />}
      {page.publicPost || page.publicSeries
        ? <PublicPost key={page.id} post={page.publicPost} series={page.publicSeries} pageId={page.id} pageUrl={markdownSite.pageUrl} lang={site.lang}>{body}</PublicPost>
        : body}
    </>
  );
}
