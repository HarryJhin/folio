/**
 * Search — PostgreSQL FTS + pg_trgm (round 4; replaces round 2's in-memory
 * substring index, which is now deleted). Config 'simple' + unaccent (no
 * stemming — DEV-PLAN's explicit, fixed uk/en compromise). Title carries
 * tsvector weight 'A', body 'B' (set at write time in storage.ts), so
 * ts_rank_cd alone already ranks title matches first; pg_trgm's `%`
 * similarity operator on title additionally catches a typo that wouldn't
 * tokenize-match at all. Permission filtering is a JOIN inside the query
 * (EXISTS against space_members, OR the space's own `visibility`), not a
 * post-filter, so an invisible space's rows are never even ranked, let alone
 * returned.
 *
 * The ACL itself is accessSql.ts's visiblePagesSql (14.10.2026), shared with
 * backlinks and the page index reads; the rules below are what it encodes.
 *
 * Round 27 (access and rights): removed the old instance-admin bypass (this
 * used to be `$2::boolean OR EXISTS(...)`, with an `isInstanceAdmin` flag
 * short-circuiting the membership check entirely). Search now applies the
 * SAME visibility rule as effectiveRole/membershipsFor in auth/session.ts:
 * an explicit `space_members` row, OR the space being `visibility:
 * 'instance'` (or `'public'`, which includes it). `isAdmin` grants nothing extra here — see docs/spec-access.md
 * §1/§2 ("not 'an admin cannot read a private space', but 'an admin cannot
 * read it silently'"). Callers (server/routes.ts, server/mcp.ts) no
 * longer pass an admin flag at all.
 */
import type { PageKind, SearchHit, SearchQueryAst } from '../shared/contracts.js';
import { isEmptySearchQuery, parseSearchQuery } from '../shared/searchQuery.js';
import { query } from './db/pool.js';
import { globalSearchNavigation } from './searchNavigation.js';
import { sqlParam, visiblePagesSql } from './accessSql.js';

/**
 * Wave 3 (search v2, Obsidian brief): `q` is parsed by shared/searchQuery.ts
 * into words, "phrases", -exclusions and the filters tag:/kind:/status:/in:/prop:
 * (grammar on SearchQueryAst in contracts.ts). All of it is one SQL statement:
 *
 *   words        plainto_tsquery('simple', unaccent(words)) — all words ANDed, exactly as before —
 *                OR a trigram-similar title (the typo net), so a plain-word query behaves as it always did
 *   "phrase"     phraseto_tsquery, ANDed with the words (the title net then only stands in for the words)
 *   -word        NOT (what the word or the phrase would match)
 *   CJK terms    in all three, a Korean, Chinese or Japanese word of two characters or more is also found inside a longer
 *                word (insideRun below): whole-word matching misses a word with a particle and a word in a compound
 *   tag:a/b      EXISTS page_tags (tag = 'a/b' OR tag LIKE 'a/b/%'), one per tag, so tags AND
 *   kind:/status: equality against a list (OR inside one operator); a page without `status` is 'published'
 *   status:todo  a value outside draft|published|archived (16.10.2026): the front matter `status` as text,
 *                case-insensitive — a vault's own workflow values. Folio's page status of such a page is 'published'
 *                (storage.ts validStatus), so `status:published` finds it as well. Same rule in every space; the
 *                public site does not publish front matter, so there it matches nothing
 *   in:folder/   path LIKE 'folder/%' (several: OR)
 *   prop:k=v     front matter: scalar text equality (case-insensitive), a list holding v, a number equal to v, a date
 *                ('2026-10-14') on that day; prop:k — the key exists
 *
 * Operators AND together; a query with no words and no phrases is a filter listing, newest change first.
 * The ACL fragment is the same one as before and is ANDed on top of everything.
 */

interface SearchRow {
  id: string;
  space: string;
  path: string;
  title: string;
  kind: PageKind;
  snippet: string;
}

/** The grammar in one paragraph, for the MCP tool descriptions (docs/AGENT-API.md has the table). */
export const SEARCH_GRAMMAR_NOTE =
  'The query takes words (all must match, as whole words; a Korean, Chinese or Japanese word of two or more characters is also found inside a longer word), "an exact phrase", -excluded words and these filters, ANDed together: tag:name (tag:a also matches a/b), kind:doc|table|board|form|pdf|office|canvas|base|artifact, status:draft|published|archived (any other value, e.g. status:todo, matches the front matter status), in:folder/ (path prefix), prop:key=value or prop:key (front matter). A query of filters alone lists the matching pages, most recently changed first.';

export const SEARCH_DEFAULT_LIMIT = 50;
export const SEARCH_MAX_LIMIT = 100;

/** `?limit=` -> 1..100, default 50. */
export function clampSearchLimit(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return SEARCH_DEFAULT_LIMIT;
  return Math.min(SEARCH_MAX_LIMIT, Math.max(1, Math.floor(n)));
}

/** `?offset=` -> a non-negative integer, default 0. */
export function clampSearchOffset(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 1_000_000) : 0;
}

export interface SearchWindow {
  limit?: number;
  offset?: number;
}

const escapeLike = (s: string): string => s.replace(/[\\%_]/g, '\\$&');

const HEADLINE_OPTIONS = `'MaxWords=30, MinWords=10, ShortWord=3, HighlightAll=false'`;

interface BuiltSearch {
  /** AND-ed conditions on `p` (everything but the ACL and the space). */
  conditions: string[];
  snippet: string;
  orderBy: string;
}

const CJK = String.raw`[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]`;
const PUNCTUATION = String.raw`[^\p{L}\p{M}\p{N}]+`;
const CJK_RE = new RegExp(CJK, 'u');
const PUNCTUATION_RE = new RegExp(PUNCTUATION, 'u');
const WORD_BREAK_RE = new RegExp(`^${PUNCTUATION}|${PUNCTUATION}$|(?<=${CJK})${PUNCTUATION}|${PUNCTUATION}(?=${CJK})|(?!(?<=\\p{N}),\\p{N})[^\\p{L}\\p{M}\\p{N}./_-]+`, 'u');

/** A single character is left to the whole-word match: inside longer words it occurs on nearly every page. */
const isInsideRun = (run: string): boolean => CJK_RE.test(run) && [...run].length > 1;

/** A phrase as its runs of letters and digits. */
const phraseRuns = (phrase: string): string[] => phrase.split(PUNCTUATION_RE).filter(Boolean);

/** A word split at its punctuation. `1,000`, `2.0`, `a/b` and `a-b` stay whole away from CJK text: their parts would find other numbers and names. */
const wordRuns = (word: string): string[] => word.split(WORD_BREAK_RE).filter(Boolean);

const trimPunctuation = (word: string): string => word.replace(new RegExp(`^${PUNCTUATION}|${PUNCTUATION}$`, 'gu'), '');

const isFoundInside = (term: string): boolean => phraseRuns(term).some(isInsideRun);

const insideRuns = (runs: string[], params: unknown[]): InsideTerm[] => [...new Set(runs.filter(isInsideRun))].map((run) => insideRun(run, params));

const wordsTsquery = (words: string[], params: unknown[]): string | null =>
  words.length > 0 ? `plainto_tsquery('simple', unaccent(${sqlParam(params, words.join(' '))}))` : null;

const phrasesTsquery = (phrases: string[], params: unknown[]): string | null =>
  phrases.length > 0 ? `(${phrases.map((ph) => `phraseto_tsquery('simple', unaccent(${sqlParam(params, ph)}))`).join(' && ')})` : null;

const allOf = (...queries: Array<string | null>): string | null => {
  const present = queries.filter((q): q is string => q !== null);
  return present.length > 1 ? `(${present.join(' && ')})` : (present[0] ?? null);
};

interface InsideTerm {
  matches: string;
  rank: string;
  /** Where the page text first holds the term; NULL when it does not. */
  position: string;
}

const isCased = (text: string): boolean => text.toLowerCase() !== text.toUpperCase();

const columnSql = (column: 'title' | 'plain_text', cased: boolean): string => (cased ? `lower(coalesce(p.${column}, ''))` : `coalesce(p.${column}, '')`);

/**
 * A word looked for as a substring of the title and the text. No index serves this: PostgreSQL reads the text of every
 * candidate page, and pg_trgm would not help with the usual two-character Korean word. The rank uses ts_rank_cd's
 * default weights (title 1, text 0.4). The logarithm of the count limits what the length of a page adds.
 */
function insideRun(run: string, params: unknown[]): InsideTerm {
  const cased = isCased(run);
  const needle = `${sqlParam(params, cased ? run.toLowerCase() : run)}::text`;
  const title = columnSql('title', cased);
  const text = columnSql('plain_text', cased);
  return {
    matches: `(strpos(${title}, ${needle}) > 0 OR strpos(${text}, ${needle}) > 0)`,
    rank: `(strpos(${title}, ${needle}) > 0)::int + 0.4 * ln(1 + (length(${text}) - length(replace(${text}, ${needle}, '')))::float8 / length(${needle}))`,
    position: `NULLIF(strpos(${text}, ${needle}), 0)`,
  };
}

/** A term also matches as a whole (`tsquery`), so that it finds at least what the whole-word match finds. */
const orWhole = (conditions: string[], tsquery: string): string => `((${conditions.join(' AND ')}) OR coalesce(p.tsv @@ ${tsquery}, false))`;

/** Every run of the word. A run left to the whole-word match may also stand in the page as part of the word as it is written (a path, for one). */
function insideWord(word: string, params: unknown[]): InsideTerm {
  const runs = wordRuns(word);
  const inside = insideRuns(runs, params);
  const whole = wordsTsquery(runs.filter((run) => !isInsideRun(run)), params);
  return {
    matches: orWhole([...inside.map((t) => t.matches), ...(whole ? [`(coalesce(p.tsv @@ ${whole}, false) OR ${insideRun(trimPunctuation(word), params).matches})`] : [])], wordsTsquery([word], params)!),
    rank: inside.map((t) => t.rank).join(' + '),
    position: `coalesce(${inside.map((t) => t.position).join(', ')})`,
  };
}

/** The words of a phrase with only spaces and punctuation between them; the first and the last may be part of a longer word. */
function insidePhrase(phrase: string, params: unknown[]): InsideTerm {
  const runs = phraseRuns(phrase);
  const inside = insideRuns(runs, params);
  const cased = isCased(phrase);
  const pattern = `${sqlParam(params, runs.map((run) => (cased ? run.toLowerCase() : run)).join('[[:space:][:punct:]]+'))}::text`;
  const title = columnSql('title', cased);
  const text = columnSql('plain_text', cased);
  return {
    matches: orWhole([...inside.map((t) => t.matches), `(${title} ~ ${pattern} OR ${text} ~ ${pattern})`], phrasesTsquery([phrase], params)!),
    rank: inside.map((t) => t.rank).join(' + '),
    position: `NULLIF(strpos(${text}, substring(${text} from ${pattern})), 0)`,
  };
}

/** Short enough for the match to stay in view where the search dialog cuts the excerpt to one line on a phone. */
const EXCERPT_BEFORE = 20;
const EXCERPT_AFTER = 180;

/** The text around position `at`, starting at a whole word when there is a space to start after. */
function excerptSql(at: string): string {
  const before = `substr(p.plain_text, ${at} - ${EXCERPT_BEFORE}, ${EXCERPT_BEFORE})`;
  return `CASE WHEN ${at} > ${EXCERPT_BEFORE + 1} THEN regexp_replace(${before}, '^\\S*\\s+', '') ELSE ${before} END || substr(p.plain_text, ${at}, ${EXCERPT_AFTER})`;
}

/** `lower(...)` comparison helpers for `prop:` — `k` and `v` are `$n::text` placeholders. */
function propCondition(prop: { key: string; value?: string }, params: unknown[]): string {
  const k = `${sqlParam(params, prop.key)}::text`;
  if (prop.value === undefined) return `p.frontmatter ? ${k}`;
  const value = prop.value;
  const v = `${sqlParam(params, value)}::text`;
  const field = `(p.frontmatter -> ${k})`;
  const alternatives = [
    `lower(p.frontmatter ->> ${k}) = lower(${v})`,
    `EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(${field}) = 'array' THEN ${field} ELSE '[]'::jsonb END) pe(val) WHERE lower(pe.val) = lower(${v}))`,
  ];
  if (/^-?\d{1,30}(?:\.\d{1,30})?$/.test(value)) alternatives.push(`(jsonb_typeof(${field}) = 'number' AND (p.frontmatter ->> ${k})::numeric = ${v}::numeric)`);
  // The index stores a YAML date as an ISO timestamp.
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) alternatives.push(`(jsonb_typeof(${field}) = 'string' AND (p.frontmatter ->> ${k}) LIKE ${v} || 'T%')`);
  return `(${alternatives.join(' OR ')})`;
}

/**
 * `publicReader`: the anonymous reader of a published site. It gets the text grammar and the filters that rest on
 * what the site shows (`kind:`, `status:`, `in:`), and `tag:` over the tags written in the BODY only — the front
 * matter is not published, so `prop:` is ignored and front matter tags are neither matched nor returned.
 */
function buildSearch(ast: SearchQueryAst, params: unknown[], publicReader: boolean): BuiltSearch {
  const conditions: string[] = [];

  const wordsParam = ast.words.length > 0 ? sqlParam(params, ast.words.join(' ')) : null;
  const positive = allOf(wordsTsquery(ast.words, params), phrasesTsquery(ast.phrases, params));

  const wholeWords = wordsTsquery(ast.words.filter((w) => !isFoundInside(w)), params);
  const wholePhrases = phrasesTsquery(ast.phrases.filter((ph) => !isFoundInside(ph)), params);
  const insideWords = ast.words.filter(isFoundInside).map((w) => insideWord(w, params));
  const insidePhrases = ast.phrases.filter(isFoundInside).map((ph) => insidePhrase(ph, params));
  const inside = [...insideWords, ...insidePhrases];

  if (wordsParam) {
    const matches = [...(wholeWords ? [`p.tsv @@ ${wholeWords}`] : []), ...insideWords.map((t) => t.matches)];
    conditions.push(`((${matches.join(' AND ')}) OR p.title % ${wordsParam})`);
  }
  if (wholePhrases) conditions.push(`p.tsv @@ ${wholePhrases}`);
  conditions.push(...insidePhrases.map((t) => t.matches));

  for (const e of ast.excluded) {
    const isPhrase = /\s/.test(e);
    if (isFoundInside(e)) conditions.push(`NOT ${(isPhrase ? insidePhrase : insideWord)(e, params).matches}`);
    else conditions.push(`NOT coalesce(p.tsv @@ ${(isPhrase ? phrasesTsquery : wordsTsquery)([e], params)}, false)`);
  }

  for (const tag of ast.tags) {
    const exact = sqlParam(params, tag);
    const children = sqlParam(params, `${escapeLike(tag)}/%`);
    conditions.push(
      `EXISTS (SELECT 1 FROM page_tags pt WHERE pt.page_id = p.id AND (pt.tag = ${exact} OR pt.tag LIKE ${children})${publicReader ? " AND pt.source = 'body'" : ''})`,
    );
  }

  if (ast.kinds.length > 0) conditions.push(`p.kind = ANY(${sqlParam(params, ast.kinds)}::text[])`);
  const statusValues = ast.statusValues ?? [];
  if (ast.statuses.length > 0 || statusValues.length > 0) {
    const alternatives: string[] = [];
    if (ast.statuses.length > 0) alternatives.push(`COALESCE(p.status, 'published') = ANY(${sqlParam(params, ast.statuses)}::text[])`);
    // The front matter is not published: an anonymous reader's `status:todo` matches nothing (never every page).
    if (statusValues.length > 0) {
      alternatives.push(publicReader ? 'false' : `lower(p.frontmatter ->> 'status') = ANY(${sqlParam(params, statusValues.map((v) => v.toLowerCase()))}::text[])`);
    }
    conditions.push(`(${alternatives.join(' OR ')})`);
  }
  if (ast.pathPrefixes.length > 0) conditions.push(`p.path LIKE ANY(${sqlParam(params, ast.pathPrefixes.map((prefix) => `${escapeLike(prefix)}%`))}::text[])`);
  if (!publicReader) for (const prop of ast.props) conditions.push(propCondition(prop, params));

  const whole = allOf(wholeWords, wholePhrases);
  const wholeRank = whole && `ts_rank_cd(p.tsv, ${whole})`;
  const rank = [
    inside.length > 0 && wholeRank ? `ln(1 + ${wholeRank})` : wholeRank,
    ...inside.map((t) => t.rank),
    wordsParam && `similarity(p.title, ${wordsParam})`,
  ].filter(Boolean).join(' + ');

  // ts_headline finds whole words only. Where the text ('b' in tsv) does not hold the query as whole words, show the text around an inside match.
  const headline = `ts_headline('simple', coalesce(NULLIF(p.plain_text, ''), p.title), ${positive ?? `''::tsquery`}, ${HEADLINE_OPTIONS})`;
  const at = `coalesce(${inside.map((t) => t.position).join(', ')})`;
  return {
    conditions,
    snippet: inside.length > 0 ? `CASE WHEN coalesce(ts_filter(p.tsv, '{b}') @@ ${positive}, false) OR ${at} IS NULL THEN ${headline} ELSE ${excerptSql(at)} END` : headline,
    orderBy: positive ? `(${rank}) DESC, p.title, p.id` : 'p.updated_at DESC, p.title, p.id',
  };
}

// ts_headline's default StartSel/StopSel are <b>/</b> (its options string doesn't
// accept an empty override in this PG version) — SearchHit.snippet is plain text.
async function runSearch(ast: SearchQueryAst, window: SearchWindow, params: unknown[], publicReader: boolean, access: (params: unknown[]) => string, global = false): Promise<SearchHit[]> {
  if (isEmptySearchQuery(ast)) return [];
  const built = buildSearch(ast, params, publicReader);
  const conditions = [...built.conditions, access(params)];
  const navigation = global ? globalSearchNavigation(params, conditions) : undefined;
  const limit = sqlParam(params, clampSearchLimit(window.limit));
  const offset = sqlParam(params, clampSearchOffset(window.offset));
  const rows = await query<SearchRow>(
    `${navigation?.cte ?? ''}
     SELECT p.id, p.space_slug AS space, p.path, p.title, p.kind,
            ${built.snippet} AS snippet
       FROM ${navigation?.cte ? 'ranked' : 'pages_index'} p
      WHERE ${navigation?.cte ? 'p.ref IS NOT NULL OR NOT p.has_topic' : conditions.join(' AND ')}
      ORDER BY ${navigation?.order ?? ''}${built.orderBy}
      LIMIT ${limit} OFFSET ${offset}`,
    params,
  );
  if (rows.length === 0) return [];

  // The hits' tags in one more query (only for the page of results, not for every match).
  const tagRows = await query<{ page_id: string; tags: string[] }>(
    `SELECT page_id, array_agg(DISTINCT tag ORDER BY tag) AS tags
       FROM page_tags
      WHERE page_id = ANY($1::text[])${publicReader ? " AND source = 'body'" : ''}
      GROUP BY page_id`,
    [rows.map((r) => r.id)],
  );
  const tagsById = new Map(tagRows.map((r) => [r.page_id, r.tags]));
  return rows.map((r) => ({
    id: r.id,
    space: r.space,
    path: r.path,
    title: r.title,
    snippet: r.snippet.replace(/<\/?b>/g, '').trim(),
    kind: r.kind,
    tags: tagsById.get(r.id) ?? [],
  }));
}

export interface SearchOptions extends SearchWindow {
  userId: string;
  /** Restrict to one space; omit to search every space the caller can see. */
  space?: string;
  /**
   * Round `.agent` (owner spec, 21.09.2026): instance admins see `.agent/**`
   * hits everywhere, same as canAdministerSpace's rule elsewhere — a space
   * admin without that flag still sees them via the per-row space_members
   * EXISTS below. Default false (every caller must say explicitly).
   */
  isInstanceAdmin?: boolean;
}

export async function searchPages(q: string, options: SearchOptions): Promise<SearchHit[]> {
  const ast = parseSearchQuery(q);
  const params: unknown[] = [];
  return runSearch(ast, options, params, false, (p) => {
    // Templates stay searchable for members (unchanged); only the index reads hide them.
    const visible = visiblePagesSql('p', { kind: 'user', userId: options.userId, isInstanceAdmin: options.isInstanceAdmin ?? false }, p);
    if (options.space === undefined) return visible;
    return `${visible}\n        AND p.space_slug = ${sqlParam(p, options.space)}`;
  }, options.space === undefined);
}

/**
 * Search for the PUBLIC SITE of one space (anonymous visitors). Same matching
 * and ranking as `searchPages`, but the only access rule is the site's own:
 * the space is published, and the page is not restricted (no `page_access`
 * row of its own or of an ancestor), not `.agent/**` and not in `_templates/` — accessSql.ts's public
 * reader, the same set as publicSites.publicReadablePageIds. No user is involved.
 */
export async function searchPublicSpace(q: string, space: string, window: SearchWindow = {}): Promise<SearchHit[]> {
  return runSearch(parseSearchQuery(q), window, [], true, (p) => visiblePagesSql('p', { kind: 'public', space }, p));
}
