import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { User } from '../shared/contracts.js';
import * as authStore from './auth/store.js';
import { deleteTestSpace, setUpTestSchema } from './db/testSchema.js';
import * as pageAccess from './pageAccess.js';
import { searchPages, searchPublicSpace } from './search.js';
import * as storage from './storage.js';

describe('search in Korean, Chinese and Japanese text (real PG)', () => {
  let teardownSchema: () => Promise<void>;
  let member: User;
  let outsiderId: string;
  let space: string;
  let weeklyId: string;

  const page = async (title: string, body: string): Promise<string> => {
    const meta = await storage.createPage({ space, parentPath: '', title, kind: 'doc' });
    await storage.writeDocBody(meta.id, `# ${title}\n\n${body}\n`);
    return meta.id;
  };
  const titles = async (q: string, userId = member.id): Promise<string[]> => (await searchPages(q, { userId, space })).map((h) => h.title);

  beforeAll(async () => {
    teardownSchema = await setUpTestSchema();
    member = await authStore.createUser({ email: 'member@hangul-search.example', name: 'Member', passwordHash: 'x', isAdmin: false });
    outsiderId = (await authStore.createUser({ email: 'outsider@hangul-search.example', name: 'Outsider', passwordHash: 'x', isAdmin: false })).id;
    space = (await storage.createSpace(`Hangul Search ${Date.now()}`, member.id)).slug;
    await authStore.setMembership(space, member.id, 'admin');

    await page('Nightly job', '매일 밤 백업을 만들고 복구는 손으로 한다.');
    weeklyId = await page('Weekly job', '주말에 백업만 만든다.');
    await page('Billing partner', '전자세금계산서를 대신 발행한다.');
    await page('전자세금계산서 안내', '발급 기한을 적는다.');
    await page('Billing notes', '세금계산서 세금계산서 세금계산서 세금계산서');
    await page('Bookshelf', '책장을 정리했다.');
    await page('Connector', '사내 MCP서버를 쓴다.');
    await page('Tokyo', '東京都庁の展望室');
    await page('Status', 'The report is ready.');
  });

  afterAll(async () => {
    await deleteTestSpace(space);
    await teardownSchema();
  });

  it('finds a word that carries a particle, and a word inside a compound', async () => {
    expect((await titles('백업')).sort()).toEqual(['Nightly job', 'Weekly job']);
    expect((await titles('세금계산서')).sort()).toEqual(['Billing notes', 'Billing partner', '전자세금계산서 안내']);
    expect(await titles('京都')).toEqual(['Tokyo']);
  });

  it('still needs every word, and combines with words of other scripts in any case', async () => {
    expect(await titles('백업 복구')).toEqual(['Nightly job']);
    expect(await titles('ready 백업')).toEqual([]);
    expect(await titles('mcp서버')).toEqual(['Connector']);
    expect(await titles('connector 서버')).toEqual(['Connector']);
  });

  it('reads a phrase as the text between the quotes, and excludes what it would find', async () => {
    expect(await titles('"밤 백업"')).toEqual(['Nightly job']);
    expect(await titles('"백업 밤"')).toEqual([]);
    expect(await titles('백업 -복구')).toEqual(['Weekly job']);
    expect(await titles('백업 -"밤 백업"')).toEqual(['Weekly job']);
  });

  it('reads punctuation in a term as a separator, as it does for other words', async () => {
    expect(await titles('백업/복구')).toEqual(['Nightly job']);
    expect((await titles('(백업)?')).sort()).toEqual(['Nightly job', 'Weekly job']);
    expect(await titles('세금계산서,')).toEqual(await titles('세금계산서'));
    expect(await titles('백업 -만들고/복구')).toEqual(['Weekly job']);
  });

  it('keeps a name such as 2.0 or a/b whole next to Korean text', async () => {
    const id = await page('Upgrade', `1.0버전은 끝났다. ${'채우는 문장이다. '.repeat(40)}2.0버전을 쓰고 A/B테스트를 한다. CI/CD 구성과 점검을 다룬다.`);
    const [hit] = await searchPages('2.0버전', { userId: member.id, space });
    expect(hit?.id).toBe(id);
    expect(hit!.snippet).toContain('2.0버전을');
    expect(await titles('a/b테스트,')).toEqual(['Upgrade']);
    expect(await titles('CI/CD·점검')).toEqual(['Upgrade']);
  });

  it('keeps the comma of an amount', async () => {
    await page('Fee', '요금은 1 인당 5,000원이다.');
    await page('Deposit', '보증금은 2,000원이고 수수료는 1,000원이다.');
    expect(await titles('1,000원')).toEqual(['Deposit']);
    expect(await titles('요금 -1,000원')).toEqual(['Fee']);
  });

  it('finds a path as it is written, and names joined by a comma or a middle dot', async () => {
    await page('Routes', '/api/문서를 읽는다. AWS, GCP비교를 한다.');
    expect(await titles('api/문서')).toEqual(['Routes']);
    expect(await titles('AWS·GCP비교')).toEqual(['Routes']);
  });

  it('finds a phrase across a line break and Markdown marks', async () => {
    await page('Invoice steps', '전자세금계산서를\n**발행**한다.');
    expect((await titles('"세금계산서를 발행"')).sort()).toEqual(['Invoice steps']);
    expect(await titles('세금계산서 -"세금계산서를 발행"')).not.toContain('Invoice steps');
  });

  it('ranks a match in the title above a few matches in the text', async () => {
    expect((await titles('세금계산서'))[0]).toBe('전자세금계산서 안내');
  });

  it('shows the text around a match deep in a long page', async () => {
    const id = await page('Long page', `${'채우는 문장이다. '.repeat(400)}여기에서 배포를 멈춘다. ${'채우는 문장이다. '.repeat(400)}`);
    const hit = (await searchPages('배포', { userId: member.id, space })).find((h) => h.id === id);
    expect(hit?.snippet).toContain('여기에서 배포를 멈춘다.');
    expect(hit!.snippet.length).toBeLessThan(300);
    expect(hit!.snippet.indexOf('배포')).toBeLessThan(25);
  });

  it('shows the match in the text when the title holds the word as well', async () => {
    const id = await page('점검 안내', '');
    await storage.writeDocBody(id, `${'채우는 문장이다. '.repeat(400)}서버점검을 마친다.\n`);
    const hit = (await searchPages('점검', { userId: member.id, space })).find((h) => h.id === id);
    expect(hit?.snippet).toContain('서버점검을 마친다.');
  });

  it('matches a single character and a word of another script as whole words only', async () => {
    expect(await titles('책')).toEqual([]);
    expect(await titles('port')).toEqual([]);
  });

  it('keeps the access rules: a non-member, a restricted page, a public site', async () => {
    expect(await titles('백업', outsiderId)).toEqual([]);
    await authStore.setSpaceVisibility(space, 'public');
    await pageAccess.setAccess(member, (await storage.getEntry(weeklyId))!, 'restricted', []);
    expect((await searchPublicSpace('백업', space)).map((h) => h.title)).toEqual(['Nightly job']);
  });
});
