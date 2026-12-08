/**
 * Team skills over MCP: list_skills, get_skill, the prompts and the Skills extension (SEP-2640), real PG + files,
 * through the SDK's in-memory transport.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Client as HostClient } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { User } from '../shared/contracts.js';
import * as authStore from './auth/store.js';
import { query } from './db/pool.js';
import { deleteTestSpace, setUpTestSchema } from './db/testSchema.js';
import { FOLIO_MCP_INSTRUCTIONS, buildFolioMcpServer, type McpActor } from './mcp.js';
import * as pageAccess from './pageAccess.js';
import * as storage from './storage.js';

async function withClient<T>(actor: McpActor, fn: (client: Client) => Promise<T>): Promise<T> {
  const server = buildFolioMcpServer(actor);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}
/** The official host-side client: it checks every entry's shape and every file's size, digest and front matter. */
async function withSkills<T>(actor: McpActor, fn: (skills: SkillsClient, client: HostClient) => Promise<T>): Promise<T> {
  const server = buildFolioMcpServer(actor);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new HostClient({ name: 'test-host', version: '1.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  try {
    return await fn(new SkillsClient(client), client);
  } finally {
    await client.close();
  }
}
const call = (actor: McpActor, name: string, args: Record<string, unknown> = {}) => withClient(actor, (c) => c.callTool({ name, arguments: args }));
const text = (r: Awaited<ReturnType<typeof call>>): string => (r.content as Array<{ text?: string }>)[0]?.text ?? '';

describe('MCP team skills (real PG)', () => {
  let teardownSchema: () => Promise<void>;
  let member: User;
  let outsider: User;
  let slug: string;
  let dir: string;
  const ids: Record<string, string> = {};
  const as = (user: User): McpActor => ({ user, scopes: ['read'], tokenId: `skills-${user.id}` });

  const put = async (rel: string, body: string): Promise<void> => {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), body);
  };

  beforeAll(async () => {
    teardownSchema = await setUpTestSchema();
    const stamp = Date.now();
    member = await authStore.createUser({ email: `skills-m-${stamp}@example.com`, name: 'Member', passwordHash: 'x', isAdmin: false });
    outsider = await authStore.createUser({ email: `skills-o-${stamp}@example.com`, name: 'Outsider', passwordHash: 'x', isAdmin: false });
    slug = (await storage.createSpace(`Skills ${stamp}`, member.id)).slug;
    await authStore.setMembership(slug, member.id, 'admin');
    dir = storage.getSpaceDir(slug);
    await put('release.md', '---\ntags: [skill]\ndescription: How we cut a release\n---\n# Release process\n\n1. Tag.\n2. Ship.\n');
    await put('plain.md', '---\ntags: [notes]\n---\n# Plain page\n\nNot a skill.\n');
    await put('secret-skill.md', '---\ntags: [skill]\ndescription: Closed\n---\n# Secret skill\n\nHidden.\n');
    await put('folio-content.md', '---\ntags: [skill]\n---\n# folio-content\n\nShadows a built-in skill.\n');
    await storage.scanSpace(slug);
    await storage.scanSpace(slug);
    for (const rel of ['release.md', 'plain.md', 'secret-skill.md']) {
      const id = await storage.getEntryIdByExactPath(slug, rel);
      if (!id) throw new Error(`no page ${rel}`);
      ids[rel] = id;
    }
    await authStore.setMembership(slug, outsider.id, 'viewer');
    await pageAccess.setAccess(member, (await storage.getEntry(ids['secret-skill.md']))!, 'restricted', []);
  });
  afterAll(async () => {
    await deleteTestSpace(slug);
    await teardownSchema();
  });

  it('list_skills lists only tagged pages the caller can read, with name, description, id and date; a built-in name is left out', async () => {
    const mine = (await call(as(member), 'list_skills')).structuredContent as { skills: Array<Record<string, string>> };
    expect(mine.skills.map((s) => s.name).sort()).toEqual(['Release process', 'Secret skill']);
    expect(mine.skills.find((s) => s.name === 'Release process')).toMatchObject({ description: 'How we cut a release', id: ids['release.md'], space: slug, updatedAt: expect.any(String) });
    const theirs = (await call(as(outsider), 'list_skills')).structuredContent as { skills: Array<Record<string, string>> };
    expect(theirs.skills.map((s) => s.name)).toEqual(['Release process']);
  });

  it('get_skill returns the text by name or id; refuses a page the caller cannot read and a plain page', async () => {
    const byName = await call(as(outsider), 'get_skill', { skill: 'release process' });
    expect(byName.isError).toBeFalsy();
    expect(byName.structuredContent).toMatchObject({ id: ids['release.md'], markdown: expect.stringContaining('2. Ship.') });
    expect((await call(as(outsider), 'get_skill', { skill: ids['release.md'] })).isError).toBeFalsy();
    for (const ref of [ids['secret-skill.md'], 'Secret skill', ids['plain.md'], 'folio-content']) {
      const r = await call(as(outsider), 'get_skill', { skill: ref });
      expect(r.isError, ref).toBe(true);
      expect(text(r)).not.toContain('Hidden');
    }
    expect((await call(as(member), 'get_skill', { skill: 'Secret skill' })).isError).toBeFalsy();
  });

  it('a page tagged after the server started shows up on the next call, in the tools and in the prompts', async () => {
    await put('late.md', '---\ntags: [skill]\ndescription: Added later\n---\n# Late skill\n\nBody.\n');
    await storage.scanSpace(slug);
    const list = (await call(as(member), 'list_skills')).structuredContent as { skills: Array<{ name: string }> };
    expect(list.skills.map((s) => s.name)).toContain('Late skill');
    const prompts = await withClient(as(member), (c) => c.listPrompts());
    expect(prompts.prompts.map((p) => p.name)).toContain('late-skill');
    const got = await withClient(as(member), (c) => c.getPrompt({ name: 'late-skill' }));
    expect(JSON.stringify(got.messages)).toContain('Body.');
    const hidden = await withClient(as(outsider), (c) => c.listPrompts());
    expect(hidden.prompts.map((p) => p.name)).not.toContain('secret-skill');
  });

  it('a public-site actor gets no skills, no prompts', async () => {
    await query(`UPDATE spaces SET visibility = 'public' WHERE slug = $1`, [slug]);
    try {
      const visitor = await authStore.findUserById(authStore.PUBLIC_VISITOR_USER_ID);
      const publicActor: McpActor = { user: visitor!, scopes: ['read'], tokenId: 'skills-public', publicSpace: slug };
      expect((await call(publicActor, 'list_skills')).isError).toBe(true);
      expect((await call(publicActor, 'get_skill', { skill: ids['release.md'] })).isError).toBe(true);
      expect((await withClient(publicActor, (c) => c.listPrompts())).prompts).toEqual([]);
    } finally {
      await query(`UPDATE spaces SET visibility = 'private' WHERE slug = $1`, [slug]);
    }
  });

  describe('names and the Skills extension', () => {
    beforeAll(async () => {
      await put('handbook.md', '---\ntags: [skill]\nname: team-wiki\ndescription: |\n  Find and edit "wiki" pages.\n  Use it for notes: too.\n---\n# Working with the wiki\n\nSearch first.\n');
      await put('review.md', '---\ntags: [skill]\n---\n# Résumé review\n\nBe kind.\n');
      await put('numeric.md', '---\ntags: [skill]\nname: "2026"\n---\n# Yearly plan\n\nPlan the year.\n');
      await put('invalid-name.md', '---\ntags: [skill]\nname: Not A Name\n---\n# Call notes\n\nWrite them down.\n');
      await storage.scanSpace(slug);
      for (const rel of ['handbook.md', 'review.md']) ids[rel] = (await storage.getEntryIdByExactPath(slug, rel))!;
    });

    it('the tools and the prompts use the front matter name, and get_skill still finds the page title', async () => {
      const list = (await call(as(member), 'list_skills')).structuredContent as { skills: Array<Record<string, string>> };
      expect(list.skills.find((s) => s.id === ids['handbook.md'])).toMatchObject({ name: 'team-wiki', title: 'Working with the wiki' });
      expect(list.skills.find((s) => s.title === 'Call notes')).toMatchObject({ name: 'Call notes' });
      for (const ref of ['team-wiki', 'working with the wiki', ids['handbook.md']]) {
        expect((await call(as(member), 'get_skill', { skill: ref })).structuredContent, ref).toMatchObject({ id: ids['handbook.md'], markdown: expect.stringContaining('Search first.') });
      }
      const prompts = await withClient(as(member), (c) => c.listPrompts());
      expect(prompts.prompts).toContainEqual(expect.objectContaining({ name: 'team-wiki', title: 'Working with the wiki' }));
    });

    it('skills/list describes each skill, and its SKILL.md passes the host-side checks', async () => {
      await withSkills(as(member), async (skills, client) => {
        expect(skills.supported).toBe(true);
        const listed = (await skills.list()).skills;
        const byName = new Map(listed.map((s) => [s.frontmatter.name, s]));
        expect([...byName.keys()]).toEqual(expect.arrayContaining(['team-wiki', 'release-process', 'secret-skill', '2026', 'call-notes', ids['review.md'].toLowerCase()]));
        expect(byName.has('folio-content')).toBe(false);

        const wiki = byName.get('team-wiki')!;
        expect(wiki.uri).toBe(`skill://${slug}/${ids['handbook.md']}/team-wiki/SKILL.md`);
        expect(wiki.frontmatter).toEqual({ name: 'team-wiki', description: 'Find and edit "wiki" pages. Use it for notes: too.' });
        expect(byName.get('call-notes')!.frontmatter.description).toBe('Team skill "Call notes"');
        for (const entry of listed) {
          const file = await skills.read(entry);
          expect(file).toMatchObject({ verified: true, mimeType: 'text/markdown' });
          expect(entry.resources).toEqual([{ uri: entry.uri, size: Buffer.byteLength(file.text!), digest: `sha256:${createHash('sha256').update(file.text!).digest('hex')}` }]);
        }
        expect((await skills.read(wiki)).body).toContain('# Working with the wiki\n\nSearch first.');

        const { resources } = await client.listResources();
        expect(resources.map((r) => r.uri).sort()).toEqual(listed.map((s) => s.uri).sort());
        expect(resources).toContainEqual({ uri: wiki.uri, ...wiki.frontmatter, title: 'Working with the wiki', mimeType: 'text/markdown' });
      });
    });

    it('skills/get returns the current digest after an edit', async () => {
      await withSkills(as(member), async (skills) => {
        const before = (await skills.list()).skills.find((s) => s.frontmatter.name === 'team-wiki')!;
        await put('handbook.md', '---\ntags: [skill]\nname: team-wiki\ndescription: Edited\n---\n# Working with the wiki\n\nRead first.\n');
        await storage.scanSpace(slug);
        await expect(skills.read(before)).rejects.toThrow();
        const { skill } = await skills.get(before.uri);
        expect(skill.frontmatter.description).toBe('Edited');
        expect((await skills.read(skill)).body).toContain('Read first.');
      });
    });

    it('a skill the caller cannot read is not listed, and its address answers like one that does not exist', async () => {
      const secret = await withSkills(as(member), async (skills) => (await skills.list()).skills.find((s) => s.frontmatter.name === 'secret-skill')!);
      await withSkills(as(outsider), async (skills, client) => {
        expect((await skills.list()).skills.map((s) => s.uri)).not.toContain(secret.uri);
        const missing = secret.uri.replace(ids['secret-skill.md'], 'missing');
        const plain = `skill://${slug}/${ids['plain.md']}/plain-page/SKILL.md`;
        for (const uri of [secret.uri, missing, plain]) {
          await expect(skills.get(uri), uri).rejects.toMatchObject({ code: -32602, message: expect.stringContaining(`No skill is served at ${uri}`) });
          await expect(client.readResource({ uri }), uri).rejects.toThrow(/not found/i);
        }
      });
    });

    it('a skill whose file is gone leaves the rest of the list intact', async () => {
      await put('gone.md', '---\ntags: [skill]\n---\n# Gone skill\n\nBody.\n');
      await storage.scanSpace(slug);
      await withSkills(as(member), async (skills) => {
        const gone = (await skills.list()).skills.find((s) => s.frontmatter.name === 'gone-skill')!;
        await fs.rm(path.join(dir, 'gone.md'));
        const names = (await skills.list()).skills.map((s) => s.frontmatter.name);
        expect(names).toContain('team-wiki');
        expect(names).not.toContain('gone-skill');
        await expect(skills.get(gone.uri)).rejects.toMatchObject({ code: -32602 });
      });
    });

    it('a skill whose front matter no longer parses leaves the rest of the list intact', async () => {
      await put('broken.md', '---\ntags: [skill]\ndescription: Fine\n---\n# Broken skill\n\nBody.\n');
      await storage.scanSpace(slug);
      await withSkills(as(member), async (skills, client) => {
        const broken = (await skills.list()).skills.find((s) => s.frontmatter.name === 'broken-skill')!;
        await put('broken.md', '---\ntags: [skill]\ndescription: Notes: how we write them\n---\n# Broken skill\n\nBody.\n');
        await storage.scanSpace(slug);
        const uris = (await skills.list()).skills.map((s) => s.uri);
        expect(uris).toContain(`skill://${slug}/${ids['handbook.md']}/team-wiki/SKILL.md`);
        expect(uris).not.toContain(broken.uri);
        expect((await client.listResources()).resources.map((r) => r.uri).sort()).toEqual(uris.sort());
        await expect(skills.get(broken.uri)).rejects.toMatchObject({ code: -32602 });
      });
      await fs.rm(path.join(dir, 'broken.md'));
      await storage.scanSpace(slug);
    });

    it('keeps to the limits of Agent Skills: a long title gives way to the page id, a long description is cut', async () => {
      await put('long.md', `---\ntags: [skill]\ndescription: ${'d'.repeat(1100)}\n---\n# ${'Long '.repeat(14)}title\n\nBody.\n`);
      await put('taken.md', '---\ntags: [skill]\nname: folio-content\n---\n# Another title\n\nShadows a built-in skill.\n');
      await storage.scanSpace(slug);
      const longId = (await storage.getEntryIdByExactPath(slug, 'long.md'))!;
      const listed = await withSkills(as(member), async (skills) => (await skills.list()).skills);
      expect(listed.find((s) => s.uri.includes(longId))!.frontmatter).toEqual({ name: longId.toLowerCase(), description: 'd'.repeat(1024) });
      expect(listed.map((s) => s.frontmatter.name)).not.toContain('folio-content');
    });

    it('every listed prompt opens, also when two skills share a name', async () => {
      await put('twin-a.md', '---\ntags: [skill]\nname: twin\n---\n# First twin\n\nBody A.\n');
      await put('twin-b.md', '---\ntags: [skill]\n---\n# Twin\n\nBody B.\n');
      await storage.scanSpace(slug);
      await withClient(as(member), async (c) => {
        const twins = (await c.listPrompts()).prompts.filter((p) => p.name.startsWith('twin'));
        expect(twins).toHaveLength(2);
        const bodies = await Promise.all(twins.map(async (p) => ((await c.getPrompt({ name: p.name })).messages[0].content as { text: string }).text));
        expect(bodies.map((b) => b.slice(-8).trim()).sort()).toEqual(['Body A.', 'Body B.']);
      });
    });

    it('a skill name goes before the same words in another page title', async () => {
      await put('cut.md', '---\ntags: [skill]\nname: deploy\n---\n# Cut a version\n\nBy name.\n');
      await put('ship.md', '---\ntags: [skill]\nname: ship\n---\n# Deploy\n\nBy title.\n');
      await storage.scanSpace(slug);
      expect((await call(as(member), 'get_skill', { skill: 'deploy' })).structuredContent).toMatchObject({ title: 'Cut a version' });
      const prompt = await withClient(as(member), (c) => c.getPrompt({ name: 'deploy' }));
      expect((prompt.messages[0].content as { text: string }).text).toContain('By name.');
    });

    it('a public-site actor is served no skill', async () => {
      const { uri } = await withSkills(as(member), async (skills) => (await skills.list()).skills.find((s) => s.frontmatter.name === 'team-wiki')!);
      await query(`UPDATE spaces SET visibility = 'public' WHERE slug = $1`, [slug]);
      try {
        const visitor = await authStore.findUserById(authStore.PUBLIC_VISITOR_USER_ID);
        await withSkills({ user: visitor!, scopes: ['read'], tokenId: 'skills-public', publicSpace: slug }, async (skills, client) => {
          expect((await skills.list()).skills).toEqual([]);
          await expect(skills.get(uri)).rejects.toMatchObject({ code: -32602 });
          await expect(client.readResource({ uri })).rejects.toThrow(/not found/i);
        });
      } finally {
        await query(`UPDATE spaces SET visibility = 'private' WHERE slug = $1`, [slug]);
      }
    });
  });

  it('the instructions name the tools in the first 512 characters and stay within 2048', () => {
    expect(FOLIO_MCP_INSTRUCTIONS.slice(0, 512)).toContain('list_skills');
    expect(FOLIO_MCP_INSTRUCTIONS.slice(0, 512)).toContain('get_skill');
    expect(FOLIO_MCP_INSTRUCTIONS.length).toBeLessThanOrEqual(2048);
  });
});
