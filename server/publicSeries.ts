import type { PageDoc } from '../shared/contracts.js';
import { baseFenceSources } from '../shared/markdownFences.js';
import { isMdxPagePath } from '../shared/mdxMarkdown.js';
import { answerGuestBase } from './bases/routes.js';
import * as collab from './collab.js';
import { folderPageIds, readableTreePages, treeFolder } from './graph.js';
import * as storage from './storage.js';
import type { PageIndexEntry } from './storage.js';

async function baseSource(parent: PageIndexEntry): Promise<string | undefined> {
  if (parent.kind === 'base') return (await storage.readBaseRaw(parent.id)).text;
  if (parent.kind !== 'doc') return undefined;
  const markdown = collab.getLiveText(parent.id) ?? (await storage.readFreshDocument(parent)).markdown;
  return baseFenceSources(markdown, isMdxPagePath(parent.relPath))[0];
}

/**
 * The series of `entry` on the public site of `space`: the rows of its parent page's base (a `.base` page, or the first
 * ```base block of a document), run as the anonymous visitor in the order of the base's first view, at most
 * `BASE_DEFAULT_LIMIT` rows. The parent is the page of the folder that holds `entry` in the public tree. Undefined when
 * that folder has no page the visitor sees (the tree shows a folder there), the parent has no base or cannot be read,
 * its base does not list `entry`, or it lists fewer than two pages: a series never keeps the page itself from being
 * served.
 */
export async function publicSeries(entry: PageIndexEntry, space: string): Promise<PageDoc['publicSeries']> {
  return seriesOf(entry, space).catch(() => undefined);
}

async function seriesOf(entry: PageIndexEntry, space: string): Promise<PageDoc['publicSeries']> {
  const pages = await readableTreePages(space, { kind: 'public', space });
  const self = pages.find((p) => p.id === entry.id);
  const folder = self ? treeFolder(self) : null;
  const parentId = folder === null ? undefined : folderPageIds(pages).get(folder);
  const parent = parentId ? await storage.getEntry(parentId) : undefined;
  if (!parent) return undefined;
  const source = await baseSource(parent);
  if (!source) return undefined;
  const result = await answerGuestBase({ kind: 'public', space }, source, parent.id, {});
  if (result.error || result.rows.length < 2 || !result.rows.some((row) => row.id === entry.id)) return undefined;
  return {
    parent: { id: parent.id, title: parent.title },
    pages: result.rows.map(({ id, title }) => ({ id, title })),
  };
}
