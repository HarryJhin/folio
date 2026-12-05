/**
 * A public page whose parent page is a base (a `.base` page, or a document whose first ```base block lists it) carries
 * that base's rows as its series: real PG + real files, the public reader only.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PageDoc, User } from '../shared/contracts.js';
import * as authStore from './auth/store.js';
import { deleteTestSpace, setUpTestSchema } from './db/testSchema.js';
import { HttpError } from './errors.js';
import * as pageAccess from './pageAccess.js';
import { buildPageDoc } from './pageDoc.js';
import { registerPublicSiteRoutes } from './publicSiteRoutes.js';
import * as storage from './storage.js';

const COURSE = `filters:
  and:
    - file.inFolder("Course")
    - 'file.name != "Aside.md"'
views:
  - type: list
    name: Lessons
    sort:
      - property: order
        direction: ASC
  - type: list
    name: Newest
    sort:
      - property: order
        direction: DESC
`;

const GUIDE = `# Guide

\`\`\`base
filters:
  and:
    - file.inFolder("Guide")
views:
  - type: table
    name: Steps
    sort:
      - property: order
        direction: DESC
\`\`\`

\`\`\`base
filters:
  and:
    - file.inFolder("Guide")
views:
  - type: table
    name: By name
    sort:
      - property: file.name
        direction: ASC
\`\`\`
`;

describe('series of a public page (real PG)', () => {
  let teardownSchema: () => Promise<void>;
  let app: FastifyInstance;
  let owner: User;
  let space: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    teardownSchema = await setUpTestSchema();
    const stamp = Date.now();
    owner = await authStore.createUser({ email: `public-series-${stamp}@example.com`, name: 'Owner', passwordHash: 'x', isAdmin: false });
    space = (await storage.createSpace(`Public Series ${stamp}`, owner.id)).slug;
    await authStore.setMembership(space, owner.id, 'admin');
    const put = async (rel: string, text: string) => {
      const file = path.join(storage.getSpaceDir(space), rel);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, text);
    };
    await put('Course.base', COURSE);
    await put('Course/one.md', '---\norder: 2\n---\n# One\n');
    await put('Course/two.md', '---\norder: 1\n---\n# Two\n');
    await put('Course/three.md', '---\norder: 3\n---\n# Three\n');
    await put('Course/Aside.md', '---\norder: 4\n---\n# Aside\n');
    await put('Guide.md', GUIDE);
    await put('Guide/a.md', '---\norder: 1\n---\n# Step A\n');
    await put('Guide/b.md', '---\norder: 2\n---\n# Step B\n');
    await put('Plain.md', '# Plain\n\nNo base here.\n');
    await put('Plain/child.md', '# Child\n');
    await put('Solo.base', COURSE.replace('file.inFolder("Course")', 'file.inFolder("Solo")'));
    await put('Solo/only.md', '# Only\n');
    await put('Broken.md', '---\ntags: [unclosed\n---\n' + GUIDE.replace('# Guide', '# Broken').replace(/Guide/g, 'Broken'));
    await put('Broken/a.md', '# Broken A\n');
    await put('Broken/b.md', '# Broken B\n');
    await fs.appendFile(path.join(storage.getSpaceDir(space), 'index.md'), '\n```base\nfilters:\n  and:\n    - file.inFolder("Loose")\nviews:\n  - type: list\n    name: Loose\n```\n');
    await put('Loose/a.md', '# Loose A\n');
    await put('Loose/b.md', '# Loose B\n');
    await storage.scanSpace(space);
    for (const [key, rel] of [
      ['course', 'Course.base'], ['one', 'Course/one.md'], ['two', 'Course/two.md'], ['three', 'Course/three.md'],
      ['aside', 'Course/Aside.md'], ['guide', 'Guide.md'], ['a', 'Guide/a.md'], ['b', 'Guide/b.md'],
      ['child', 'Plain/child.md'], ['only', 'Solo/only.md'], ['brokenA', 'Broken/a.md'], ['looseA', 'Loose/a.md'],
    ] as const) {
      const id = await storage.getEntryIdByExactPath(space, rel);
      if (!id) throw new Error(`no page ${rel}`);
      ids[key] = id;
    }
    await pageAccess.setAccess(owner, (await storage.getEntry(ids.three))!, 'restricted', []);
    await authStore.setSpaceVisibility(space, 'public');

    app = Fastify();
    app.decorateRequest('authUser', null);
    app.setErrorHandler((err, _request, reply) => {
      if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message });
      return reply.status(500).send({ error: err instanceof Error ? err.message : 'internal error' });
    });
    registerPublicSiteRoutes(app);
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (space) await deleteTestSpace(space).catch(() => {});
    await teardownSchema();
  });

  const series = async (pageId: string): Promise<PageDoc['publicSeries']> => {
    const res = await app.inject({ method: 'GET', url: `/api/public/spaces/${space}/pages/${pageId}` });
    expect(res.statusCode).toBe(200);
    return (res.json() as { page: PageDoc }).page.publicSeries;
  };

  it('lists the public rows of the parent .base page in the order of its first view', async () => {
    expect(await series(ids.one)).toEqual({
      parent: { id: ids.course, title: 'Course' },
      pages: [{ id: ids.two, title: 'Two' }, { id: ids.one, title: 'One' }],
    });
  });

  it('uses the first base block of a parent document', async () => {
    expect(await series(ids.a)).toEqual({
      parent: { id: ids.guide, title: 'Guide' },
      pages: [{ id: ids.b, title: 'Step B' }, { id: ids.a, title: 'Step A' }],
    });
  });

  it('gives no series to a page its parent base does not list, to a lone row, or under a parent without a base', async () => {
    expect(await series(ids.aside)).toBeUndefined();
    expect(await series(ids.only)).toBeUndefined();
    expect(await series(ids.child)).toBeUndefined();
  });

  it('gives no series to a page in a folder without a page, though a page above it lists the folder', async () => {
    expect(await series(ids.looseA)).toBeUndefined();
  });

  it('still serves the page, without a series, when the parent cannot be read', async () => {
    expect(await series(ids.brokenA)).toBeUndefined();
  });

  it('is not part of the page the app reads', async () => {
    const entry = (await storage.getEntry(ids.one))!;
    expect((await buildPageDoc(entry, { kind: 'user', userId: owner.id, isInstanceAdmin: false })).publicSeries).toBeUndefined();
  });
});
