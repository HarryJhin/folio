import { createHash } from 'node:crypto';
import * as yamlModule from 'js-yaml';
import { z } from 'zod';
import type { PageDoc } from '../shared/contracts.js';
import { baseFenceSources } from '../shared/markdownFences.js';
import { query, queryOne, withTransaction } from './db/pool.js';
import { readFrontmatterBlock } from './frontmatter.js';

const yaml = (yamlModule as unknown as { default?: typeof yamlModule }).default ?? yamlModule;
const blogYaml = yaml.DEFAULT_SCHEMA.extend({
  implicit: [
    new yaml.Type('tag:yaml.org,2002:timestamp', {
      kind: 'scalar',
      resolve: (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:$|[Tt \t])/.test(value),
      construct: (value: string) => value,
    }),
  ],
});
type Issue = NonNullable<PageDoc['publishIssue']>;
export interface BlogFields {
  date?: string;
  published?: boolean;
  toc?: boolean;
  slug?: string;
  issue?: Issue;
  sourceHash?: string;
  /** The document holds a ```base block: without a date or an issue it lists other pages and is never a post. */
  listing?: boolean;
}

export function isBlogSpace(space: string): boolean {
  return !!space && space === process.env.FOLIO_BLOG_SPACE;
}

const dateWithTimeZone = z.iso.datetime({ offset: true });

function publicationDate(value: unknown): string | undefined {
  const result = dateWithTimeZone.safeParse(value);
  if (!result.success) return undefined;
  const iso = new Date(result.data).toISOString();
  return /^[0-9]{4}-/.test(iso) && !iso.startsWith('0000-') ? iso : undefined;
}

/** Whether a document's text holds a ```base block, as its reading view renders it. */
export function listsPages(markdown: string, mdx = false): boolean {
  return baseFenceSources(markdown, mdx).length > 0;
}

export function parseBlogFields(raw: string, mdx = false): BlogFields {
  return { ...parseFrontmatterFields(raw), listing: listsPages(raw, mdx) };
}

function parseFrontmatterFields(raw: string): BlogFields {
  const block = readFrontmatterBlock(raw);
  if (!block.parseable) return { issue: 'date' };
  if (!block.text) return {};
  try {
    const lines = block.text.trimEnd().split(/\r?\n/);
    const values = yaml.load(lines.slice(1, -1).join('\n'), { schema: blogYaml }) as Record<string, unknown> | undefined;
    if (!values) return {};
    const result: BlogFields = { toc: values.toc !== false };
    if ('published' in values) {
      if (typeof values.published !== 'boolean') return { issue: 'published' };
      result.published = values.published;
    }
    if ('date' in values) {
      const date = publicationDate(values.date);
      if (!date) return { issue: 'date' };
      result.date = date;
    }
    if ('slug' in values) {
      const slug = values.slug;
      if (typeof slug !== 'string' || !slug.trim() || /^\.{1,2}$|\.md$|[\/\\\p{Cc}]/iu.test(slug) || Buffer.byteLength(slug) > 512) {
        return { issue: 'slug' };
      }
      result.slug = slug;
    }
    return result;
  } catch {
    return { issue: 'date' };
  }
}

export function indexBlogSource(source: Buffer | string, mdx = false): BlogFields & { sourceHash: string } {
  const text = typeof source === 'string' ? source : source.toString('utf8');
  return { ...parseBlogFields(text, mdx), sourceHash: createHash('sha256').update(source).digest('hex') };
}

export async function configureBlogPublishing(space: string, undatedIds: string[]): Promise<void> {
  await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO blog_settings(space_slug,undated_ids) VALUES ($1,$2)
      ON CONFLICT (space_slug) DO UPDATE SET index_ids='{}', undated_ids=EXCLUDED.undated_ids`,
      [space, undatedIds],
    );
    await client.query('SELECT refresh_blog_space($1)', [space]);
  });
}

export async function recordDuePublications(): Promise<void> {
  await query(`UPDATE blog_posts SET first_published_at=ready_at
    WHERE first_published_at IS NULL AND NOT legacy AND ready_at <= current_timestamp`);
}

export async function startBlogPublishing(): Promise<void> {
  const space = process.env.FOLIO_BLOG_SPACE;
  if (!space) return;
  const ids = (key: string) =>
    (process.env[key] ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
  await configureBlogPublishing(space, ids('FOLIO_BLOG_UNDATED_IDS'));
  await indexBlogFields(space);
  await recordDuePublications();
  setInterval(() => {
    void recordDuePublications().catch((error) => console.error('[blog] recording scheduled publications:', error));
  }, 15_000).unref();
}

/** Whether the blog fields of the row `alias` of pages_index hold `sourceHash` and `listing`; a scan reads the file again otherwise. */
export function blogFieldsCurrentSql(alias: string): string {
  return `(${alias}.blog_fields->>'sourceHash' IS NOT NULL AND ${alias}.blog_fields ? 'listing')`;
}

/** Reads again the documents of `space` whose blog fields lack `sourceHash` or `listing`. */
export async function indexBlogFields(space: string): Promise<void> {
  const missing = await query<{ path: string }>(
    `SELECT path FROM pages_index p WHERE space_slug=$1 AND kind='doc' AND NOT ${blogFieldsCurrentSql('p')}`,
    [space],
  );
  if (missing.length) {
    const { scanPaths } = await import('./storage.js');
    await scanPaths(space, { files: missing.map((row) => row.path) });
  }
}

export function blogAvailableSql(alias: string): string {
  return `(${alias}.kind <> 'doc' OR NOT EXISTS (SELECT FROM blog_settings bs WHERE bs.space_slug=${alias}.space_slug AND NOT (blog_listing(${alias}.blog_fields) AND coalesce((${alias}.blog_fields->>'published')::boolean, true)))
    OR EXISTS (SELECT FROM blog_posts bp WHERE bp.space_slug=${alias}.space_slug AND bp.page_id=${alias}.id AND bp.ready_at <= current_timestamp))`;
}

export async function publicPostSlugs(space: string): Promise<Record<string, string>> {
  const rows = await query<{ id: string; slug: string }>(
    `SELECT p.page_id AS id,p.slug FROM blog_posts p
    JOIN blog_open_pages a ON a.space_slug=p.space_slug AND a.id=p.page_id
    WHERE p.space_slug=$1 AND p.ready_at <= current_timestamp`,
    [space],
  );
  return Object.fromEntries(rows.map((row) => [row.id, row.slug]));
}

export async function findPostBySlug(space: string, slug: string): Promise<{ id: string; slug: string } | undefined> {
  return queryOne(
    `SELECT p.page_id AS id,p.slug FROM blog_post_slugs s JOIN blog_posts p USING (space_slug,page_id)
    JOIN blog_open_pages a ON a.space_slug=p.space_slug AND a.id=p.page_id
    WHERE s.space_slug=$1 AND s.slug=$2 AND p.ready_at <= current_timestamp`,
    [space, slug],
  );
}

export async function postMetadata(space: string, id: string): Promise<PageDoc['publicPost']> {
  return queryOne(
    `SELECT x.blog_fields->>'date' AS date,coalesce((x.blog_fields->>'toc')::boolean,true) AS toc
    FROM pages_index x JOIN blog_posts p ON p.space_slug=x.space_slug AND p.page_id=x.id
    WHERE p.space_slug=$1 AND p.page_id=$2 AND p.ready_at <= current_timestamp`,
    [space, id],
  );
}

export async function postIssue(space: string, id: string): Promise<PageDoc['publishIssue']> {
  const post = await queryOne<{ issue: Issue | null }>('SELECT issue FROM blog_posts WHERE space_slug=$1 AND page_id=$2', [space, id]);
  return post?.issue ?? undefined;
}
