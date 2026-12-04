import { findPostBySlug, isBlogSpace, publicPostSlugs } from './blogPublishing.js';
import { findPublicMovedPage, isPublicPage, type PublicSpace } from './publicSites.js';
import { getEntry, type PageIndexEntry } from './storage.js';

export type PublicPageAddress = { kind: 'page'; id: string } | { kind: 'post'; slug: string };

export async function resolvePublicPageId(site: Pick<PublicSpace, 'slug'>, id: string): Promise<PageIndexEntry | undefined> {
  if (!id || id.startsWith('dir:')) return undefined;
  const entry = await getEntry(id).catch(() => undefined);
  if (!entry) return findPublicMovedPage(site, id);
  return entry.space === site.slug && await isPublicPage(entry) ? entry : undefined;
}

export async function resolvePublicPageAddress(
  site: Pick<PublicSpace, 'slug'>,
  address: PublicPageAddress,
): Promise<{ entry: PageIndexEntry; postSlug?: string; moved: boolean } | undefined> {
  if (address.kind === 'post') {
    if (!isBlogSpace(site.slug)) return undefined;
    const post = await findPostBySlug(site.slug, address.slug);
    if (!post) return undefined;
    const entry = await getEntry(post.id);
    if (!entry || entry.space !== site.slug || !(await isPublicPage(entry))) return undefined;
    return { entry, postSlug: post.slug, moved: post.slug !== address.slug };
  }

  const entry = await resolvePublicPageId(site, address.id);
  if (!entry) return undefined;
  const postSlug = isBlogSpace(site.slug) ? (await publicPostSlugs(site.slug))[entry.id] : undefined;
  return { entry, postSlug, moved: entry.id !== address.id || !!postSlug };
}
