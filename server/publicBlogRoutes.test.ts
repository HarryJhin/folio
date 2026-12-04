import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { User } from '../shared/contracts.js';
import * as auth from './auth/store.js';
import { configureBlogPublishing } from './blogPublishing.js';
import { deleteTestSpace, setUpTestSchema } from './db/testSchema.js';
import { HttpError } from './errors.js';
import { buildChatCard } from './integrations/chat/card.js';
import { buildPageDoc } from './pageDoc.js';
import { setAccess } from './pageAccess.js';
import { updatePageProperties } from './properties.js';
import { registerPublicLlmsRoutes } from './publicLlms.js';
import { registerPublicSeoRoutes } from './publicSeo.js';
import { resolvePublicSiteHead } from './publicSiteMeta.js';
import { registerPublicSiteRoutes, updatePublicSettings } from './publicSiteRoutes.js';
import { invalidatePublicSiteCache } from './publicSites.js';
import * as storage from './storage.js';

const origin = 'https://wiki.example.com';
const host = 'journal.example.com';
const date = '2020-05-04T12:00:00Z';

describe('public post addresses', () => {
  let cleanup: () => Promise<void>;
  let space: string;
  let admin: User;
  let pageId: string;
  const app = Fastify();
  const read = (url: string) => app.inject({ method: 'GET', url, headers: { host } });
  const head = (path: string) => resolvePublicSiteHead(host, path, 'https://' + host);
  const update = (fields: Record<string, unknown>) => updatePageProperties(pageId, { properties: { date, ...fields } }, true);

  beforeAll(async () => {
    cleanup = await setUpTestSchema();
    vi.stubEnv('PUBLIC_URL', origin);
    admin = await auth.createUser({ email: 'editor@example.com', name: 'Editor', passwordHash: 'x', isAdmin: true });
    space = (await storage.createSpace('Journal', admin.id)).slug;
    vi.stubEnv('FOLIO_BLOG_SPACE', space);
    const home = await storage.resolve(space, '');
    await configureBlogPublishing(space, [home.id], []);
    await auth.setSpaceVisibility(space, 'public');
    await updatePublicSettings(admin, space, { subdomain: null, domain: host, allowDownload: false, allowAssistant: false }, origin);
    pageId = (await storage.createPage({ space, parentPath: '', title: 'Release notes', kind: 'doc' })).id;

    app.setErrorHandler((error, _request, reply) => reply.code(error instanceof HttpError ? error.status : 500).send({ error: String(error) }));
    registerPublicSiteRoutes(app);
    registerPublicSeoRoutes(app);
    registerPublicLlmsRoutes(app);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    if (space) await deleteTestSpace(space);
    await cleanup?.();
    vi.unstubAllEnvs();
    invalidatePublicSiteCache();
  });

  it('uses the same address in HTML, sitemap, site info, link previews and Markdown, and removes access on withdrawal', async () => {
    await update({ slug: 'release', toc: false });
    await update({ slug: 'changes', toc: false });
    const canonical = 'https://' + host + '/posts/changes';
    const prefix = '/public/' + space;
    expect((await head('/posts/changes'))?.site?.seo).toMatchObject({ canonical, markdownUrl: canonical + '.md' });
    expect((await head('/posts/release'))?.redirectTo).toBe('/posts/changes');
    expect((await head('/p/' + pageId))?.redirectTo).toBe('/posts/changes');
    expect((await resolvePublicSiteHead('wiki.example.com', prefix + '/p/' + pageId, origin))?.redirectTo).toBe(prefix + '/posts/changes');
    expect((await resolvePublicSiteHead('wiki.example.com', prefix + '/posts/changes', origin))?.site?.seo?.canonical).toBe(canonical);
    const sitemap = await read('/sitemap.xml');
    expect(sitemap.body).toContain('<loc>' + canonical + '</loc>');
    expect(sitemap.headers['cache-control']).toBe('no-store');
    expect((await read('/llms.txt')).body).toContain(canonical + '.md');
    expect((await read('/llms-full.txt')).body).toContain('URL: ' + canonical);
    expect((await read('/posts/changes.md')).statusCode).toBe(200);
    const moved = await read('/posts/release.md?source=guide');
    expect(moved.statusCode).toBe(301);
    expect(moved.headers.location).toBe('/posts/changes.md?source=guide');
    expect((await read('/api/public/site')).json().postSlugs[pageId]).toBe('changes');
    const payload = await read('/api/public/spaces/' + space + '/pages/' + pageId);
    expect(payload.json().page.publicPost).toEqual({ date: '2020-05-04T12:00:00.000Z', toc: false });
    expect(payload.headers['cache-control']).toBe('no-store');
    expect((await buildChatCard(canonical, null, origin))?.status).toBe('ok');

    await update({ published: false });
    for (const path of ['/posts/changes', '/posts/release', '/p/' + pageId, '/posts/unknown']) {
      const result = await head(path);
      expect(result?.status, path).toBe(404);
      expect(result?.redirectTo, path).toBeUndefined();
    }
    expect((await read('/posts/release.md')).statusCode).toBe(404);
    expect((await read('/api/public/site')).json().postSlugs).not.toHaveProperty(pageId);
    expect((await read('/sitemap.xml')).body).not.toContain('/posts/');
    expect((await buildChatCard(canonical, null, origin))?.status).toBe('noaccess');
  });
  it('keeps scheduled or restricted posts off direct and historical addresses', async () => {
    const entry = await storage.requireEntry(pageId);
    await update({ date: 'not a date' });
    expect((await buildPageDoc(entry, { kind: 'user', userId: admin.id, isInstanceAdmin: true })).publishIssue).toBe('date');
    expect((await read('/api/public/spaces/' + space + '/pages/' + pageId)).statusCode).toBe(404);
    await update({ date: '2099-06-08T09:00:00+09:00', slug: 'changes' });
    expect((await head('/posts/changes'))?.status).toBe(404);
    await update({ slug: 'changes' });
    await setAccess(admin, entry, 'restricted', []);
    for (const path of ['/p/' + pageId, '/posts/release', '/posts/changes']) {
      const result = await head(path);
      expect(result?.status, path).toBe(404);
      expect(result?.redirectTo, path).toBeUndefined();
    }
  });
  it('returns not found for article URLs on a blog host after the space is closed', async () => {
    await auth.setSpaceVisibility(space, 'private');
    for (const pathname of ['/p/' + pageId, '/posts/changes']) {
      expect(await head(pathname)).toEqual({ status: 404, noStore: true });
      expect(await resolvePublicSiteHead('wiki.example.com', pathname, origin)).toBeUndefined();
    }
  });
});
