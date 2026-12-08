/**
 * Reads of the page index (index v2, Obsidian brief wave 1b) for REST and MCP.
 * Every query filters with accessSql.ts's visiblePagesSql IN SQL — the same
 * rules as search — so a page the caller may not read is never returned, never
 * counted, and never named through a link:
 *  - backlinks, tags, unresolved links and orphans count only SOURCE pages the
 *    caller may read; `_templates/` sources are left out (a template is not
 *    content);
 *  - an outbound link whose target page the caller may not read is reported the
 *    way a missing page is (kind 'unresolved', no id, no fragment check, the
 *    path as written) — the MCP "page not found" rule: a closed page and a page
 *    that does not exist look the same.
 */
import { readFile } from 'node:fs/promises';
import type {
  BacklinkContext,
  LinkFragmentKind,
  LinkKind,
  LinkSyntax,
  OrphanPage,
  PageHeading,
  PageLinkRef,
  PageMeta,
  PageMetadata,
  PageTagRef,
  SpaceTag,
  UnresolvedLinksResponse,
} from '../../shared/contracts.js';
import { query, queryOne } from '../db/pool.js';
import { wikiPropertiesFor } from '../../shared/verification.js';
import { readFrontmatterBlock } from '../frontmatter.js';
import { frontmatterEtag } from '../properties.js';
import { getEntry, type PageIndexEntry } from '../storage.js';
import { sqlParam, visiblePagesSql, type PageViewer } from '../accessSql.js';
import { frontmatterJson } from './store.js';
import { applyWikilinkCatalog, spaceWikilinkCatalog } from './wikilinkCatalog.js';
import { APP_LINK_SHAPE, isWikiSyntax, unresolvedWikiPath } from './resolve.js';

const ORDER_SENTINEL = Number.MAX_SAFE_INTEGER;

export const UNRESOLVED_DEFAULT_LIMIT = 100;
export const UNRESOLVED_MAX_LIMIT = 500;

/** `?limit=` / the MCP argument -> 1..500, default 100. */
export function clampUnresolvedLimit(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return UNRESOLVED_DEFAULT_LIMIT;
  return Math.min(UNRESOLVED_MAX_LIMIT, Math.max(1, Math.floor(n)));
}

/** `?offset=` -> a non-negative integer, default 0. */
export function clampOffset(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export type VisibleBacklink = PageMeta & BacklinkContext;

interface BacklinkRow {
  id: string;
  space_slug: string;
  path: string;
  kind: PageMeta['kind'];
  title: string;
  sort_order: number | null;
  status: string | null;
  updated_at: string;
  syntax: LinkSyntax;
  fragment: string | null;
  line: number;
  context: string;
}

/**
 * GET /api/pages/:id/backlinks and MCP get_backlinks: one entry per resolved
 * page link INTO `targetPageId` from a source the viewer may read — the page's
 * usual meta plus where the link is (syntax, fragment, line, context). A page
 * linking twice appears twice (clients dedupe by id); sorted by title, path, line.
 */
export async function getVisibleBacklinks(targetPageId: string, viewer: PageViewer): Promise<VisibleBacklink[]> {
  const params: unknown[] = [targetPageId];
  const visible = visiblePagesSql('p', viewer, params, { excludeTemplates: true });
  const rows = await query<BacklinkRow>(
    `SELECT p.id, p.space_slug, p.path, p.kind, p.title, p.sort_order, p.status, p.updated_at,
            l.syntax, l.fragment, l.line, l.context
       FROM page_links l
       JOIN pages_index p ON p.id = l.source_page_id
      WHERE l.target_page_id = $1 AND l.kind = 'page' AND ${visible}
      ORDER BY p.title, p.path, l.line, l.id`,
    params,
  );
  return rows.map((r) => ({
    id: r.id,
    space: r.space_slug,
    path: r.path,
    kind: r.kind,
    title: r.title,
    order: r.sort_order ?? ORDER_SENTINEL,
    status: (r.status ?? 'published') as PageMeta['status'],
    updatedAt: new Date(r.updated_at).toISOString(),
    syntax: r.syntax,
    fragment: r.fragment,
    line: r.line,
    context: r.context,
  }));
}

interface LinkRow {
  target_path: string;
  link_path: string;
  target_page_id: string | null;
  syntax: LinkSyntax;
  kind: LinkKind;
  fragment: string | null;
  fragment_kind: LinkFragmentKind | null;
  fragment_resolved: boolean | null;
  display_text: string | null;
  line: number;
  context: string;
  target_visible: boolean;
}

async function readLinkRows(pageId: string, viewer: PageViewer): Promise<LinkRow[]> {
  const linkParams: unknown[] = [pageId];
  // A link target is "seen" by the same rules as any page, templates included (a link to one is a real link).
  const targetVisible = visiblePagesSql('t', viewer, linkParams);
  return query<LinkRow>(
    `SELECT l.target_path, l.link_path, l.target_page_id, l.syntax, l.kind, l.fragment, l.fragment_kind, l.fragment_resolved,
            l.display_text, l.line, l.context,
            (t.id IS NOT NULL AND ${targetVisible}) AS target_visible
       FROM page_links l
       LEFT JOIN pages_index t ON t.id = l.target_page_id
      WHERE l.source_page_id = $1
      ORDER BY l.line, l.id`,
    linkParams,
  );
}

function pageLinkRef(l: LinkRow): PageLinkRef {
  const hidden = l.kind === 'page' && !l.target_visible;
  return {
    // The path as written is not a leak, even for a target the caller cannot read; the reading view matches wikilinks by it.
    linkPath: l.link_path,
    // A hidden app link (`/s/<space>/p/<id>`) was resolved BY ID: its target_path is the closed page's path, which
    // the link as written does not say — report the route as written instead.
    targetPath: hidden ? (isWikiSyntax(l.syntax) ? unresolvedWikiPath(l.link_path) : APP_LINK_SHAPE.test(l.link_path) ? l.link_path : l.target_path) : l.target_path,
    targetPageId: hidden ? null : l.target_page_id,
    syntax: l.syntax,
    kind: hidden ? 'unresolved' : l.kind,
    fragment: l.fragment,
    fragmentKind: l.fragment_kind,
    fragmentResolved: hidden ? null : l.fragment_resolved,
    displayText: l.display_text,
    line: l.line,
    context: l.context,
  };
}

/**
 * The typed outbound links of a page, for what `viewer` may read (the route checks the page itself). A target the
 * viewer cannot read is reported like a missing one — kind 'unresolved', no id, no fragment check, the path as
 * written. Used by GET /api/pages/:id/meta (inside PageMetadata) and by the public site's /links route, which
 * sends ONLY this.
 */
export async function getPageLinks(pageId: string, viewer: PageViewer): Promise<PageLinkRef[]> {
  return (await readLinkRows(pageId, viewer)).map(pageLinkRef);
}

export async function getSharedPageLinks(
  pageId: string,
  space: string,
  pageIds: ReadonlySet<string>,
  mayReadFile: (path: string) => Promise<boolean>,
): Promise<PageLinkRef[]> {
  const rows = await readLinkRows(pageId, { kind: 'share', pageIds });
  const links: PageLinkRef[] = [];
  for (const row of rows) {
    const filePage = row.kind === 'page' && !/\.mdx?$/i.test(row.target_path) && /\.[a-z0-9]+$/i.test(row.target_path);
    if (row.kind === 'page' && row.target_visible && !(filePage && (row.syntax === 'image' || row.syntax === 'embed'))) {
      links.push({ ...pageLinkRef(row), targetSpace: space, displayText: null, context: '' });
    } else if ((row.kind === 'asset' || filePage) && row.target_path && await mayReadFile(row.target_path)) {
      links.push({
        ...pageLinkRef(row), kind: 'asset', targetPath: row.target_path, targetPageId: null,
        fragment: null, fragmentKind: null, fragmentResolved: null, displayText: null, context: '',
      });
    }
  }
  return links;
}

/** Unambiguous visible matches for repository-root wikilinks written in the source space ($1). */
function repositoryWikilinkMatches(refs: string, visible: string): string {
  return `SELECT written, min(p.id) AS id, min(p.path) AS path, min(p.space_slug) AS space_slug
       FROM spaces src
       JOIN spaces dst ON dst.repo_url = src.repo_url AND dst.branch = src.branch AND dst.root_path <> ''
       CROSS JOIN (${refs}) AS refs(written)
       CROSS JOIN LATERAL (SELECT substr(written, length(dst.root_path) + 2) AS rel) AS target
       JOIN pages_index p ON p.space_slug = dst.slug AND p.kind = 'doc'
                         AND p.path IN (target.rel, target.rel || '.md', target.rel || '.mdx')
      WHERE src.slug = $1 AND src.repo_url <> ''
        AND starts_with(written, dst.root_path || '/') AND ${visible}
      GROUP BY written HAVING count(*) = 1`;
}

/** A repository may be split into several spaces by root_path. Complete unresolved note links at read time,
 * when both the target branch and the actual reader's permissions are known. Public/share views remain space-local. */
async function resolveRepositoryWikilinks(space: string, links: PageLinkRef[], viewer: PageViewer): Promise<void> {
  if (viewer.kind !== 'user') return;
  const unresolved = links.filter(l => l.kind === 'unresolved' && l.syntax === 'wikilink' && l.linkPath.includes('/'));
  if (!unresolved.length) return;

  const paths = [...new Set(unresolved.map(l => l.linkPath))];
  const params: unknown[] = [space, paths];
  const visible = visiblePagesSql('p', viewer, params);
  const matches = await query<{ written: string; id: string; path: string; space_slug: string }>(
    repositoryWikilinkMatches('SELECT unnest($2::text[])', visible),
    params,
  );
  const byPath = new Map(matches.map(m => [m.written, m]));
  for (const link of unresolved) {
    const match = byPath.get(link.linkPath);
    if (match) {
      link.kind = 'page';
      link.targetPageId = match.id;
      link.targetPath = match.path;
      link.targetSpace = match.space_slug;
    }
  }
}

/** GET /api/pages/:id/meta and MCP get_page_metadata, for a page the caller may already read (the route checks). */
export async function getPageMetadata(page: Pick<PageIndexEntry, 'id' | 'space' | 'relPath' | 'title'> | PageIndexEntry, viewer: PageViewer): Promise<PageMetadata> {
  const row = await queryOne<{ frontmatter: Record<string, unknown> | null; meta_version: number }>('SELECT frontmatter, meta_version FROM pages_index WHERE id = $1', [page.id]);
  const headings = await query<PageHeading>('SELECT level, text, slug, line FROM page_headings WHERE page_id = $1 ORDER BY position', [page.id]);
  const blocks = await query<{ blockId: string; line: number }>('SELECT block_id AS "blockId", line FROM page_blocks WHERE page_id = $1 ORDER BY line, block_id', [page.id]);
  const tags = await query<PageTagRef>(`SELECT tag, source, line FROM page_tags WHERE page_id = $1 ORDER BY (source = 'body'), line NULLS FIRST, tag`, [page.id]);

  const links = await getPageLinks(page.id, viewer);
  await resolveRepositoryWikilinks(page.space, links, viewer);
  await applyWikilinkCatalog(page, links, viewer);

  const countParams: unknown[] = [page.id];
  const sourceVisible = visiblePagesSql('s', viewer, countParams, { excludeTemplates: true });
  const count = await queryOne<{ n: number }>(
    `SELECT COUNT(*)::int AS n
       FROM page_links l JOIN pages_index s ON s.id = l.source_page_id
      WHERE l.target_page_id = $1 AND l.kind = 'page' AND ${sourceVisible}`,
    countParams,
  );

  const entry = 'absPath' in page ? page : await getEntry(page.id);
  let properties = row?.frontmatter ?? {};
  let propertyEtag: string | null | undefined;
  if (entry?.kind === 'doc') {
    const raw = await readFile(entry.absPath, 'utf8').catch(() => undefined);
    if (raw !== undefined) {
      const block = readFrontmatterBlock(raw);
      // Metadata has always exposed the index's JSON representation, including ISO timestamps.
      properties = JSON.parse(frontmatterJson(block.data));
      if (block.parseable) propertyEtag = frontmatterEtag(block.text);
    }
  }
  const wikiProperties = entry && wikiPropertiesFor(entry.kind, properties);
  return {
    id: page.id,
    space: page.space,
    path: page.relPath,
    title: page.title,
    headings,
    blocks,
    tags,
    properties,
    ...(wikiProperties && { wikiProperties }),
    ...(propertyEtag !== undefined && { propertyEtag }),
    links,
    backlinkCount: count?.n ?? 0,
    metaVersion: row?.meta_version ?? 0,
  };
}

/** GET /api/spaces/:space/tags: every tag on a page the caller may read, with the number of such pages; by tag. */
export async function listSpaceTags(space: string, viewer: PageViewer): Promise<SpaceTag[]> {
  const params: unknown[] = [space];
  const visible = visiblePagesSql('p', viewer, params, { excludeTemplates: true });
  return query<SpaceTag>(
    `SELECT t.tag, COUNT(DISTINCT t.page_id)::int AS pages
       FROM page_tags t
       JOIN pages_index p ON p.id = t.page_id
      WHERE p.space_slug = $1 AND ${visible}
      GROUP BY t.tag
      ORDER BY t.tag`,
    params,
  );
}

/** A tag with the pages that carry it exactly and the pages under it (itself or any child), as the viewer may read them. */
export interface SpaceTagCount {
  tag: string;
  /** Distinct readable pages carrying this very tag — the `pages` of GET /api/spaces/:space/tags. */
  pages: number;
  /** Distinct readable pages carrying this tag or a child `tag/…`. */
  total: number;
}

/**
 * Every tag the viewer can see in a space, and every ancestor of one (`a/b` makes `a` a row too), with both counts:
 * the same visibility rule and the same `pages` as listSpaceTags (MCP list_tags builds the tree from it).
 */
export async function listSpaceTagCounts(space: string, viewer: PageViewer): Promise<SpaceTagCount[]> {
  const params: unknown[] = [space];
  const visible = visiblePagesSql('p', viewer, params, { excludeTemplates: true });
  return query<SpaceTagCount>(
    `SELECT a.node AS tag,
            COUNT(DISTINCT t.page_id) FILTER (WHERE t.tag = a.node)::int AS pages,
            COUNT(DISTINCT t.page_id)::int AS total
       FROM page_tags t
       JOIN pages_index p ON p.id = t.page_id
       CROSS JOIN LATERAL (
         SELECT array_to_string((string_to_array(t.tag, '/'))[1:n], '/') AS node
           FROM generate_series(1, cardinality(string_to_array(t.tag, '/'))) AS n
       ) a
      WHERE p.space_slug = $1 AND ${visible}
      GROUP BY a.node
      ORDER BY a.node`,
    params,
  );
}

/** GET /api/spaces/:space/unresolved-links: links to nothing, from sources the caller may read; by target path, then source path. */
export async function listUnresolvedLinks(space: string, viewer: PageViewer, page: { limit: number; offset: number }): Promise<UnresolvedLinksResponse> {
  const params: unknown[] = [space];
  const visible = visiblePagesSql('p', viewer, params, { excludeTemplates: true });
  let from = `FROM page_links l JOIN pages_index p ON p.id = l.source_page_id WHERE p.space_slug = $1 AND l.kind = 'unresolved' AND ${visible}`;
  let targetPath = 'l.target_path';
  let ctes = '';
  if (viewer.kind === 'user') {
    const catalog = sqlParam(params, JSON.stringify(spaceWikilinkCatalog(space, viewer) ?? {}));
    const targetVisible = visiblePagesSql('p', viewer, params);
    const refs = "SELECT DISTINCT link_path FROM candidates WHERE kind = 'unresolved' AND syntax = 'wikilink' AND strpos(link_path, '/') > 0";
    ctes = `WITH candidates AS (
      SELECT l.*, p.path AS source_path, p.title AS source_title, catalog.route
        FROM page_links l JOIN pages_index p ON p.id = l.source_page_id
        CROSS JOIN LATERAL (SELECT CASE WHEN l.syntax IN ('wikilink', 'embed', 'md')
          THEN ${catalog}::jsonb -> p.path -> l.link_path END AS route) catalog
       WHERE p.space_slug = $1 AND ${visible} AND (l.kind = 'unresolved' OR catalog.route IS NOT NULL)
    ), repo_targets AS (${repositoryWikilinkMatches(refs, targetVisible)}), mapped_targets AS (
      SELECT DISTINCT c.route FROM candidates c
        JOIN pages_index p ON p.space_slug = c.route->>0 AND p.path = c.route->>1 AND p.kind = 'doc'
        JOIN spaces dst ON dst.slug = p.space_slug
        JOIN spaces src ON src.slug = $1 AND src.repo_url <> '' AND src.repo_url = dst.repo_url
       WHERE ${targetVisible}
    ) `;
    from = `FROM candidates l
      LEFT JOIN repo_targets r ON l.syntax = 'wikilink' AND l.link_path = r.written
      LEFT JOIN mapped_targets m ON m.route = l.route
      WHERE CASE WHEN l.route IS NOT NULL THEN m.route IS NULL ELSE r.written IS NULL END`;
    // A missing catalog target is reported using the link as written, as on page metadata.
    targetPath = `CASE WHEN l.route IS NULL THEN l.target_path
                       WHEN l.syntax = 'md' OR l.link_path ~* '[.]mdx?$' THEN l.link_path ELSE l.link_path || '.md' END`;
  }
  const source = viewer.kind === 'user'
    ? 'l.source_page_id AS source_id, l.source_path, l.source_title'
    : 'p.id AS source_id, p.path AS source_path, p.title AS source_title';
  const limit = sqlParam(params, page.limit);
  const offset = sqlParam(params, page.offset);
  const result = await queryOne<UnresolvedLinksResponse>(
    `${ctes ? ctes + ',' : 'WITH'} unresolved AS (
       SELECT ${source}, ${targetPath} AS target_path, l.syntax, l.fragment, l.line, l.context, l.id ${from}
     ) SELECT (SELECT count(*)::int FROM unresolved) AS total,
       COALESCE((SELECT json_agg(item) FROM (
         SELECT source_id AS "sourceId", source_path AS "sourcePath", source_title AS "sourceTitle",
                target_path AS "targetPath", syntax, fragment, line, context
           FROM unresolved ORDER BY target_path, source_path, line, id LIMIT ${limit} OFFSET ${offset}
       ) item), '[]'::json) AS links`,
    params,
  );
  return result!;
}

/**
 * GET /api/spaces/:space/orphans: pages the caller may read that no page they
 * may read links to (a page's links to itself do not count) — except the space
 * index page, `_templates/` and `.agent/`. By path.
 */
export async function listOrphans(space: string, viewer: PageViewer): Promise<OrphanPage[]> {
  const params: unknown[] = [space];
  const visible = visiblePagesSql('p', viewer, params, { excludeTemplates: true });
  const sourceVisible = visiblePagesSql('s', viewer, params, { excludeTemplates: true });
  const rows = await query<{ id: string; path: string; title: string; updated_at: string }>(
    `SELECT p.id, p.path, p.title, p.updated_at
       FROM pages_index p
      WHERE p.space_slug = $1 AND ${visible}
        AND NOT (p.path = '.agent' OR substr(p.path, 1, 7) = '.agent/')
        AND NOT (p.is_index AND strpos(p.path, '/') = 0)
        AND NOT EXISTS (
          SELECT 1 FROM page_links l JOIN pages_index s ON s.id = l.source_page_id
           WHERE l.target_page_id = p.id AND l.kind = 'page' AND s.id <> p.id AND ${sourceVisible}
        )
      ORDER BY p.path`,
    params,
  );
  return rows.map((r) => ({ id: r.id, path: r.path, title: r.title, updatedAt: new Date(r.updated_at).toISOString() }));
}
