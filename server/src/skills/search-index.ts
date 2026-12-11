import type { Skill, SkillFileRead } from '@mcp-skills/shared';
import MiniSearch from 'minisearch';
import { stemmer } from 'stemmer';
import { namesSomething } from './identifiers.ts';
import { parseMarkdown } from './markdown.ts';
import type { Section } from './sections.ts';
import { splitSections } from './sections.ts';
import type { VectorDoc, VectorStore } from './vector-store.ts';

/** The `path` of a passage in the skill's own body (SKILL.md, or the flat `.md`), rather than in a supporting file. */
export const BODY_PATH = '';

/** One section of a skill that matched a query. */
export interface Passage {
  /** The supporting file it is in, relative to the skill's folder; {@link BODY_PATH} for the skill's own body. */
  path: string;
  /** The heading it sits under; empty for text before a file's first heading. */
  heading: string;
  /** A short stretch of its text around the first matched term, whitespace collapsed. */
  snippet: string;
  /** Its BM25 score; only comparable to the scores of the same search. */
  score: number;
}

/** One skill a search found, with the sections that made it match. */
export interface SkillHit {
  skill: Skill;
  /** Its rank score; 0 when the search had no query and nothing was ranked. */
  score: number;
  /** Its best-matching sections, best first; empty when the search had no query. */
  passages: Passage[];
}

/**
 * How a search ranks: by BM25 alone, by the cosine of embedded passages alone, or by both fused. The last two need a
 * vector store; without one every search is lexical.
 */
export type SearchMode = 'lexical' | 'dense' | 'hybrid';

/** How a ranked search ranks, past its query. */
export interface RankOptions {
  /** Left out: hybrid when the index has a vector store, else lexical. */
  mode?: SearchMode;
  /** The least cosine a passage found only by its vector needs to count; left out, {@link MIN_COSINE}. */
  minCosine?: number;
  /** Whether a query that names something is fused by score towards BM25 rather than by rank; left out, true. */
  routeNames?: boolean;
  /**
   * Hybrid only: fuse the two sides' rankings of skills, each skill ranked as that side alone would rank it, rather than
   * fusing passages and adding them up per skill.
   */
  fuseSkills?: boolean;
}

/** What a catalogue search takes. */
export interface SkillSearchOptions extends RankOptions {
  /** Free text; the terms are ranked by BM25, so a skill need not contain all of them. */
  query: string;
  /** Keeps only the skills carrying at least one of these, case ignored; empty keeps them all. */
  tags: string[];
  /** Most skills to return when the query ranks them. */
  limit: number;
}

/** What the index needs from its host. */
export interface SkillSearchIndexDeps {
  /** Every skill to index, whichever endpoint serves it; a search then narrows to the skills it is given. */
  getSkills: () => Skill[];
  /** Reads a supporting file; left out, only skill metadata and bodies are indexed. */
  readFile?: (skillName: string, relPath: string) => Promise<Pick<SkillFileRead, 'content' | 'binary'>>;
  /** Where passages are embedded; left out, the index is BM25 only. */
  vectors?: VectorStore;
  /** How BM25 sees text; left out, as it always has. */
  lexical?: LexicalOptions;
}

/** Changes to how BM25 sees text, each off unless set; the benchmark measures them one by one. */
export interface LexicalOptions {
  /** Reduce words to their Porter stem on both sides, so `deploying` matches `deploy`. */
  stem?: boolean;
  /** Index a section's heading with the headings it sits under (`Security › Secrets`), not alone. */
  trail?: boolean;
  /** Keep a joined name (`max_batch`, `src/cli.ts`, `--dry-run`) as one more term beside its parts. */
  wholeIdentifiers?: boolean;
  /** MiniSearch's BM25 parameters; left out, its defaults (k 1.2, b 0.7, d 0.5). */
  bm25?: { k: number; b: number; d: number };
  /**
   * Index the skill's example requests (frontmatter `examples`, a list of strings) as their own field at this boost, and
   * embed each as a piece of the skill's metadata; left out, they are ignored.
   */
  examples?: number;
}

/** One document a search ranked, by BM25, by cosine or by both. */
interface RankedDoc {
  id: number;
  score: number;
  /** The document terms BM25 matched in it; none when only its vector found it. */
  terms: string[];
  /** The query terms BM25 matched in it. */
  queryTerms: string[];
}

/** One indexed document: a skill's metadata, or one section of its body or a supporting file. */
interface IndexDoc {
  id: number;
  name?: string;
  description?: string;
  tags?: string;
  examples?: string;
  path?: string;
  heading?: string;
  text?: string;
}

/** What the index remembers about a document beyond its text fields. */
interface DocInfo {
  skill: string;
  /** Present for a section document; absent for the metadata document. */
  chunk?: Section & { path: string };
}

/** The `k` of reciprocal rank fusion: a document at rank r of a list adds 1 / (k + r). ragdown's, and the usual one. */
const RRF_K = 60;

/** How many of each side's best documents are fused. */
const FUSION_POOL = 100;

/** How much BM25 counts against cosine when a query that names something is fused by score. ragdown measured 0.8. */
const NAMED_LEXICAL_WEIGHT = 0.8;

/**
 * The least cosine a passage found only by its vector needs, for the default model (granite-small): ragdown measured
 * on-topic questions above 0.8 and unrelated prompts up to 0.75. The benchmark sweeps it.
 */
export const MIN_COSINE = 0.75;

/** Words too common to tell skills apart; dropped from documents and queries alike. */
const STOP_WORDS = new Set(
  (
    'a an and are as at be but by can do does for from has have how i if in into is it its me my not of on or ' +
    'should so than that the their then there these this those to was we what when where which while who why ' +
    'will with would you your'
  ).split(' '),
);

/** How much a hit in each field counts, relative to body text. */
const FIELD_BOOST = { name: 4, tags: 3, description: 2, heading: 2, path: 1.5, text: 1 };

/** Shortest query term that also matches longer words it begins (`menu` → `menus`). */
const MIN_PREFIX_LENGTH = 3;

/** Shortest query term that also matches near-misses (`comobox` → `combobox`). */
const MIN_FUZZY_LENGTH = 5;

/** The edit distance a fuzzy term may be off by, as a fraction of its length. */
const FUZZY_DISTANCE = 0.2;

/** How many of a skill's best sections add to its score; further ones add nothing. */
const COUNTED_SECTIONS = 3;

/** Each counted section adds this fraction of what the one before it added (best adds all of its score). */
const SECTION_DECAY = 0.5;

/** How many of a skill's best-matching sections a catalogue search names. */
export const PASSAGES_PER_SKILL = 3;

/** Score multiplier for a skill whose metadata or body holds every query term verbatim. */
const LITERAL_BONUS = 1.25;

/** Score for a skill found only by verbatim substring (mid-word), so it ranks after every BM25 hit. */
const LITERAL_ONLY_SCORE = 1e-6;

/** Largest supporting file that is read and indexed, in bytes. */
const MAX_INDEXED_FILE_BYTES = 262_144; // 256 KiB

/** Characters of a snippet. */
const SNIPPET_LENGTH = 200;

/** Characters a snippet starts before the first matched term. */
const SNIPPET_LEAD = 60;

/** Extensions of the supporting files that are split at their headings; others are one section each. */
const MARKDOWN_EXT_RE = /\.(md|markdown|mdx)$/i;

/** A file's extension, dropped before its path is indexed so `.md` does not match everything. */
const EXTENSION_RE = /\.[^./]+$/;

/** The boundary inside a camelCase word, where `useAppForm` is split into `use`, `app`, `form`. */
const CAMEL_BOUNDARY_RE = /(?<=[a-z0-9])(?=[A-Z])/;

/** A word of letters only, the one kind of term that is stemmed: a name or a number is left as it is. */
const PLAIN_WORD_RE = /^\p{Ll}+$/u;

/** A name joined by `_ . / : -`, or a flag; the default tokenizer splits it at the joins. */
const JOINED_NAME_RE = /(?:--?)?[\p{L}\p{N}]+(?:[_./:-][\p{L}\p{N}]+)+|--[\p{L}\p{N}][\p{L}\p{N}-]*/gu;

/**
 * Makes the term processing an index's options ask for.
 *
 * @param options - The lexical options.
 * @returns How a document token and a query token become terms, and how text becomes tokens.
 */
function termProcessing(options: LexicalOptions) {
  const finish = (term: string) => (options.stem && PLAIN_WORD_RE.test(term) ? stemmer(term) : term);
  const defaultTokenize = MiniSearch.getDefault('tokenize') as (text: string) => string[];
  const tokenize = options.wholeIdentifiers
    ? (text: string) => [...defaultTokenize(text), ...(text.match(JOINED_NAME_RE) ?? [])]
    : defaultTokenize;
  /** A document token's terms: the lower-cased word, plus its camelCase parts; null for a stop word. */
  const indexTerms = (token: string): string[] | null => {
    const lower = token.toLowerCase();
    if (STOP_WORDS.has(lower)) {
      return null;
    }
    const parts = token
      .split(CAMEL_BOUNDARY_RE)
      .map((part) => part.toLowerCase())
      .filter((part) => part.length > 1 && part !== lower && STOP_WORDS.has(part) === false);
    return [...new Set([lower, ...parts].map(finish))];
  };
  /** A query token's term: the lower-cased word; null for a stop word. */
  const queryTerm = (token: string): string | null => {
    const lower = token.toLowerCase();
    return STOP_WORDS.has(lower) ? null : finish(lower);
  };
  return { indexTerms, queryTerm, tokenize };
}

/**
 * Turns a query token into its search term, for counting a query's terms.
 *
 * @param token - One token of the query.
 * @returns The lower-cased word, or null for a stop word.
 */
function queryTerm(token: string): string | null {
  const lower = token.toLowerCase();
  return STOP_WORDS.has(lower) ? null : lower;
}

/**
 * Splits a query into its distinct search terms, as the index sees them.
 *
 * @param query - The free-text query.
 * @returns The terms, stop words dropped.
 */
function queryTerms(query: string): string[] {
  const tokenize = MiniSearch.getDefault('tokenize') as (text: string) => string[];
  const terms = tokenize(query)
    .map(queryTerm)
    .filter((term): term is string => typeof term === 'string' && term.length > 0);
  return [...new Set(terms)];
}

/**
 * A skill's example requests: its frontmatter `examples`, when that is a list of strings.
 *
 * @param skill - The skill.
 * @returns The requests; none when the key is missing or not a list.
 */
function examplesOf(skill: Skill): string[] {
  const examples: unknown = skill.frontmatter.examples;
  return Array.isArray(examples) ? examples.filter((example): example is string => typeof example === 'string') : [];
}

/**
 * Tells whether a skill carries at least one of the wanted tags.
 *
 * @param skill - The skill to test.
 * @param wantTags - Lower-cased tags; none means every skill matches.
 * @returns True when the skill passes the tag filter.
 */
function matchesTags(skill: Skill, wantTags: string[]): boolean {
  if (wantTags.length === 0) {
    return true;
  }
  const skillTags = skill.tags.map((t) => t.toLowerCase());
  return wantTags.some((t) => skillTags.includes(t));
}

/**
 * Tells whether every word of a query appears verbatim in a skill's name, description, tags or body.
 *
 * @param skill - The skill to test.
 * @param words - Lower-cased query words.
 * @returns True when each is a substring there; false for no words.
 *
 * @remarks
 * This was the whole search before ranking. It is kept so a mid-word literal (`AppForm` in `useAppForm`) still finds
 * the skill, and so a skill holding every word ranks above one holding some.
 */
function holdsEveryWord(skill: Skill, words: string[]): boolean {
  if (words.length === 0) {
    return false;
  }
  const haystack = `${skill.name}\n${skill.description}\n${skill.tags.join(' ')}\n${skill.body}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/**
 * Splits a file's text into the sections that are indexed.
 *
 * @param content - The file's text.
 * @param relPath - Its path, which decides whether it is Markdown.
 * @returns Its sections; a Markdown file loses its frontmatter and splits at headings, any other is one section.
 */
function fileSections(content: string, relPath: string): Section[] {
  if (MARKDOWN_EXT_RE.test(relPath)) {
    return splitSections(parseMarkdown(content).body);
  }
  const text = content.trim();
  return text.length > 0 ? [{ heading: '', text }] : [];
}

/**
 * Cuts a short stretch of a section around the first term the search matched in it.
 *
 * @param text - The section's text.
 * @param terms - The document terms the search matched.
 * @returns The stretch, whitespace collapsed, with `…` where it was cut.
 */
function snippetOf(text: string, terms: string[]): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const lower = flat.toLowerCase();
  const positions = terms.map((term) => lower.indexOf(term)).filter((at) => at >= 0);
  const first = positions.length > 0 ? Math.min(...positions) : 0;
  // Start on a word boundary, so the snippet does not open on half a word.
  const leadStart = Math.max(0, first - SNIPPET_LEAD);
  const space = leadStart > 0 ? flat.indexOf(' ', leadStart) : -1;
  const start = space >= 0 && space < first ? space + 1 : leadStart;
  const end = Math.min(flat.length, start + SNIPPET_LENGTH);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}

/** Orders hits best first, then by name so equal scores come out the same way every time. */
function byScore(a: { score: number; name: string }, b: { score: number; name: string }): number {
  return b.score - a.score || a.name.localeCompare(b.name);
}

/**
 * A BM25 index over skills: each one's metadata, and each section of its body and its text supporting files.
 *
 * @remarks
 * It is built on the first search and kept current from then on: before each search, any skill whose object the
 * store has replaced (every load and reload makes new ones) is indexed again, and any the store dropped is removed.
 * One index serves every endpoint of a store; each search narrows it to the skills its endpoint serves.
 */
export class SkillSearchIndex {
  private readonly deps: SkillSearchIndexDeps;
  private readonly mini: MiniSearch<IndexDoc>;
  /** Per indexed document, which skill it belongs to and, for a section, the section itself. */
  private readonly docs = new Map<number, DocInfo>();
  /** Per skill name, the skill object last indexed and the ids of its documents. */
  private readonly indexed = new Map<string, { skill: Skill; ids: number[] }>();
  /** The id the next document gets. */
  private nextId = 0;
  /** The refresh in progress or last finished; refreshes run one at a time. */
  private refreshing: Promise<void> = Promise.resolve();

  /**
   * Sets the index up empty; nothing is read until the first search.
   *
   * @param deps - Where the skills and their files come from.
   */
  constructor(deps: SkillSearchIndexDeps) {
    this.deps = deps;
    const lexical = deps.lexical ?? {};
    const terms = termProcessing(lexical);
    this.mini = new MiniSearch<IndexDoc>({
      fields: ['name', 'description', 'tags', 'examples', 'path', 'heading', 'text'],
      storeFields: [],
      tokenize: terms.tokenize,
      processTerm: terms.indexTerms,
      searchOptions: {
        ...(lexical.bm25 === undefined ? {} : { bm25: lexical.bm25 }),
        tokenize: terms.tokenize,
        processTerm: terms.queryTerm,
        boost: { ...FIELD_BOOST, examples: lexical.examples ?? 0 },
        combineWith: 'OR',
        prefix: (term) => term.length >= MIN_PREFIX_LENGTH,
        fuzzy: (term) => (term.length >= MIN_FUZZY_LENGTH ? FUZZY_DISTANCE : false),
      },
    });
  }

  /**
   * Ranks skills against a query, after a tag filter.
   *
   * @param served - The skills to search among, in the order to keep when nothing is ranked.
   * @param options - The query, tag filter and result cap.
   * @returns With a query, the matches best first, at most `limit`, each with its best sections; without one, every
   * skill that passes the tag filter, in the given order and unranked.
   */
  async search(served: Skill[], options: SkillSearchOptions): Promise<SkillHit[]> {
    const wantTags = options.tags.map((t) => t.trim().toLowerCase()).filter(Boolean);
    const candidates = served.filter((skill) => matchesTags(skill, wantTags));
    const terms = queryTerms(options.query);
    const words = options.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      return candidates.map((skill) => ({ skill, score: 0, passages: [] }));
    }

    await this.refresh();
    const byName = new Map(candidates.map((skill) => [skill.name, skill]));
    const mode = this.modeOf(options);
    if (mode === 'hybrid' && options.fuseSkills) {
      return this.fuseSkillRankings(candidates, options);
    }
    const results = await this.rankDocs(options.query, (id) => byName.has(this.skillOf({ id })), options);

    const perSkill = new Map<string, { meta: number; sections: RankedDoc[]; terms: Set<string> }>();
    for (const result of results) {
      const name = this.skillOf(result);
      const entry = perSkill.get(name) ?? { meta: 0, sections: [], terms: new Set<string>() };
      perSkill.set(name, entry);
      for (const term of result.queryTerms) {
        entry.terms.add(term);
      }
      if (this.docs.get(result.id)?.chunk) {
        entry.sections.push(result);
      } else {
        entry.meta += result.score;
      }
    }

    // A query word that is all stop words still counts for the verbatim check, so `how to` finds something.
    const literalWords = words.filter((word) => STOP_WORDS.has(word) === false);
    const checkedWords = literalWords.length > 0 ? literalWords : words;
    const hits: Array<SkillHit & { name: string }> = [];
    for (const skill of candidates) {
      const entry = perSkill.get(skill.name);
      const isLiteral = holdsEveryWord(skill, checkedWords);
      if (entry === undefined) {
        if (isLiteral) {
          hits.push({ name: skill.name, skill, score: LITERAL_ONLY_SCORE, passages: [] });
        }
        continue;
      }
      const sectionScore = entry.sections
        .slice(0, COUNTED_SECTIONS)
        .reduce((sum, result, i) => sum + result.score * SECTION_DECAY ** i, 0);
      // Matching more of the query's terms counts: a skill with all of them keeps its whole score, one with
      // a single term of many keeps about half. Only BM25 sees terms, so a fused or cosine ranking skips it.
      const coverage = terms.length > 0 && mode === 'lexical' ? entry.terms.size / terms.length : 1;
      const score = (entry.meta + sectionScore) * ((1 + coverage) / 2) * (isLiteral ? LITERAL_BONUS : 1);
      const passages = entry.sections.slice(0, PASSAGES_PER_SKILL).map((result) => this.passageOf(result));
      hits.push({ name: skill.name, skill, score, passages });
    }
    return hits
      .sort(byScore)
      .slice(0, options.limit)
      .map(({ skill, score, passages }) => ({ skill, score, passages }));
  }

  /**
   * Ranks the sections of one skill against a query.
   *
   * @param skill - The skill to look inside.
   * @param query - Free text.
   * @param limit - Most sections to return.
   * @returns The matching sections of its body and supporting files, best first.
   */
  async searchPassages(skill: Skill, query: string, limit: number, options: RankOptions = {}): Promise<Passage[]> {
    if (query.trim().length === 0) {
      return [];
    }
    await this.refresh();
    const results = await this.rankDocs(
      query,
      (id) => {
        const info = this.docs.get(id);
        return info?.skill === skill.name && info.chunk !== undefined;
      },
      options,
    );
    return results.slice(0, limit).map((result) => this.passageOf(result));
  }

  /**
   * Fuses the skill rankings of BM25 alone and cosine alone by reciprocal rank (or, for a query that names something,
   * by score weighted towards BM25).
   *
   * @param candidates - The skills that passed the tag filter.
   * @param options - The search.
   * @returns The fused hits, best first; each keeps BM25's passages where it has them, else cosine's.
   */
  private async fuseSkillRankings(candidates: Skill[], options: SkillSearchOptions): Promise<SkillHit[]> {
    const wide = { ...options, limit: candidates.length, fuseSkills: false };
    const lexical = await this.search(candidates, { ...wide, mode: 'lexical' });
    const dense = await this.search(candidates, { ...wide, mode: 'dense' });
    const isNamed = (options.routeNames ?? true) && namesSomething(options.query);
    const fused = new Map<string, { hit: SkillHit; score: number }>();
    const addSide = (side: SkillHit[], weight: number) => {
      const top = side[0]?.score ?? 0;
      const bottom = side.at(-1)?.score ?? 0;
      const span = top - bottom;
      side.forEach((hit, rank) => {
        const share = isNamed ? weight * (span > 0 ? (hit.score - bottom) / span : 1) : 1 / (RRF_K + rank + 1);
        const entry = fused.get(hit.skill.name);
        const keep = entry === undefined || entry.hit.passages.length === 0 ? hit : entry.hit;
        fused.set(hit.skill.name, { hit: keep, score: (entry?.score ?? 0) + share });
      });
    };
    addSide(lexical, NAMED_LEXICAL_WEIGHT);
    addSide(dense, 1 - NAMED_LEXICAL_WEIGHT);
    return [...fused.values()]
      .map(({ hit, score }) => ({ name: hit.skill.name, skill: hit.skill, score, passages: hit.passages }))
      .sort(byScore)
      .slice(0, options.limit)
      .map(({ skill, score, passages }) => ({ skill, score, passages }));
  }

  /**
   * The mode a search runs in.
   *
   * @param options - What the search asked for.
   * @returns Its mode; lexical whatever it asked when there is no vector store.
   */
  private modeOf(options: RankOptions): SearchMode {
    if (this.deps.vectors === undefined) {
      return 'lexical';
    }
    return options.mode ?? 'hybrid';
  }

  /**
   * Ranks the documents a search may see.
   *
   * @param query - The free-text query.
   * @param accept - Which document ids it may see.
   * @param options - The mode, cosine floor and routing.
   * @returns The documents best first. Lexical: BM25's ranking. Dense: by cosine, at or over the floor. Hybrid: both
   * sides' best fused by reciprocal rank, or, for a query that names something, by score weighted towards BM25; a
   * document only the vector side found needs the floor.
   */
  private async rankDocs(query: string, accept: (id: number) => boolean, options: RankOptions): Promise<RankedDoc[]> {
    const mode = this.modeOf(options);
    const lexical: RankedDoc[] =
      mode === 'dense' || queryTerms(query).length === 0
        ? []
        : this.mini
            .search(query, { filter: (r) => accept(r.id) })
            .map((r) => ({ id: r.id, score: r.score, terms: r.terms, queryTerms: r.queryTerms }));
    const vectors = this.deps.vectors;
    if (mode === 'lexical' || vectors === undefined) {
      return lexical;
    }

    const minCosine = options.minCosine ?? MIN_COSINE;
    const cosines = vectors.score(await vectors.embedQuery(query), accept);
    const dense = [...cosines]
      .filter(([, value]) => value >= minCosine)
      .sort((a, b) => b[1] - a[1])
      .slice(0, FUSION_POOL)
      .map(([id, score]): RankedDoc => ({ id, score, terms: [], queryTerms: [] }));
    if (mode === 'dense') {
      return dense;
    }

    const lexicalPool = lexical.slice(0, FUSION_POOL);
    const byId = new Map<number, RankedDoc>();
    const fused = new Map<number, number>();
    const isNamed = (options.routeNames ?? true) && namesSomething(query);
    const addSide = (side: RankedDoc[], weight: number) => {
      const top = side[0]?.score ?? 0;
      const bottom = side.at(-1)?.score ?? 0;
      const span = top - bottom;
      side.forEach((doc, rank) => {
        if (byId.has(doc.id) === false || doc.terms.length > 0) {
          byId.set(doc.id, doc);
        }
        const share = isNamed ? weight * (span > 0 ? (doc.score - bottom) / span : 1) : 1 / (RRF_K + rank + 1);
        fused.set(doc.id, (fused.get(doc.id) ?? 0) + share);
      });
    };
    addSide(lexicalPool, NAMED_LEXICAL_WEIGHT);
    addSide(dense, 1 - NAMED_LEXICAL_WEIGHT);
    return [...fused]
      .map(([id, score]) => {
        const doc = byId.get(id) ?? { id, score, terms: [], queryTerms: [] };
        return { ...doc, score };
      })
      .sort((a, b) => b.score - a.score);
  }

  /**
   * Brings the index up to date with the store, one refresh at a time.
   *
   * @returns Once every skill the store holds now is indexed as it is now.
   */
  private refresh(): Promise<void> {
    this.refreshing = this.refreshing
      .then(() => this.sync())
      .catch((err: unknown) => {
        console.error('Skill search index refresh failed:', err);
      });
    return this.refreshing;
  }

  /** Drops the skills the store no longer holds and indexes again each one it has replaced. */
  private async sync(): Promise<void> {
    const current = this.deps.getSkills();
    const names = new Set(current.map((skill) => skill.name));
    for (const name of [...this.indexed.keys()]) {
      if (names.has(name) === false) {
        this.drop(name);
      }
    }
    const stale = current.filter((skill) => this.indexed.get(skill.name)?.skill !== skill);
    const built = await Promise.all(stale.map(async (skill) => ({ skill, sections: await this.sectionsOf(skill) })));
    for (const { skill, sections } of built) {
      this.drop(skill.name);
      this.add(skill, sections);
      await this.embed(skill, sections);
    }
  }

  /**
   * Collects every section of a skill that is indexed: its body's, then each text supporting file's.
   *
   * @param skill - The skill to read.
   * @returns The sections with the path each came from; a file that cannot be read, is binary or is too big is left
   * out.
   */
  private async sectionsOf(skill: Skill): Promise<Array<Section & { path: string }>> {
    const sections = splitSections(skill.body).map((section) => ({ ...section, path: BODY_PATH }));
    const readFile = this.deps.readFile;
    if (readFile === undefined) {
      return sections;
    }
    const files = skill.files.filter((file) => file.type === 'file' && file.size <= MAX_INDEXED_FILE_BYTES);
    const reads = await Promise.all(
      files.map(async (file) => {
        try {
          const read = await readFile(skill.name, file.path);
          return read.binary ? [] : fileSections(read.content, file.path).map((s) => ({ ...s, path: file.path }));
        } catch {
          // Deleted or replaced between the listing and the read: the next refresh picks the new state up.
          return [];
        }
      }),
    );
    return [...sections, ...reads.flat()];
  }

  /**
   * Adds a skill's documents: one for its metadata and one per section.
   *
   * @param skill - The skill.
   * @param sections - Its sections, as {@link sectionsOf} returns them.
   */
  private add(skill: Skill, sections: Array<Section & { path: string }>): void {
    const ids: number[] = [];
    const docs: IndexDoc[] = [];
    const metaId = this.nextId++;
    ids.push(metaId);
    this.docs.set(metaId, { skill: skill.name });
    docs.push({
      id: metaId,
      name: skill.name,
      description: skill.description,
      tags: skill.tags.join(' '),
      ...(this.deps.lexical?.examples === undefined ? {} : { examples: examplesOf(skill).join('\n') }),
    });
    for (const section of sections) {
      const id = this.nextId++;
      ids.push(id);
      this.docs.set(id, { skill: skill.name, chunk: section });
      docs.push({
        id,
        path: section.path.replace(EXTENSION_RE, ''),
        heading:
          this.deps.lexical?.trail && section.trail !== undefined
            ? [...section.trail, section.heading].join(' › ')
            : section.heading,
        text: section.text,
      });
    }
    this.mini.addAll(docs);
    this.indexed.set(skill.name, { skill, ids });
  }

  /**
   * Embeds a skill's documents, when the index has a vector store.
   *
   * @param skill - The skill, just added.
   * @param sections - Its sections, as {@link sectionsOf} returns them.
   */
  private async embed(skill: Skill, sections: Array<Section & { path: string }>): Promise<void> {
    const vectors = this.deps.vectors;
    const ids = this.indexed.get(skill.name)?.ids;
    if (vectors === undefined || ids === undefined) {
      return;
    }
    const [metaId, ...sectionIds] = ids;
    const docs: VectorDoc[] = [];
    if (metaId !== undefined) {
      const tags = skill.tags.length > 0 ? `\nTags: ${skill.tags.join(', ')}` : '';
      docs.push({
        id: metaId,
        breadcrumb: skill.name,
        text: `${skill.description}${tags}`,
        ...(this.deps.lexical?.examples === undefined ? {} : { pieces: examplesOf(skill) }),
      });
    }
    sections.forEach((section, i) => {
      const id = sectionIds[i];
      if (id !== undefined) {
        const trail = [skill.name, section.path || 'SKILL.md', section.heading].filter(Boolean).join(' › ');
        docs.push({ id, breadcrumb: trail, text: section.text || section.heading });
      }
    });
    try {
      await vectors.add(docs);
    } catch (error) {
      // BM25 still answers; the passages of this skill are only missing from the vector side.
      console.error(`Embedding the skill "${skill.name}" failed:`, error);
    }
  }

  /**
   * Removes every document of one skill.
   *
   * @param name - The skill's name; nothing happens when it is not indexed.
   */
  private drop(name: string): void {
    const entry = this.indexed.get(name);
    if (entry === undefined) {
      return;
    }
    for (const id of entry.ids) {
      this.mini.discard(id);
      this.docs.delete(id);
    }
    this.deps.vectors?.remove(entry.ids);
    this.indexed.delete(name);
  }

  /**
   * Names the skill a search result belongs to.
   *
   * @param result - A result of this index.
   * @returns The skill's name; empty if the document has since been dropped.
   */
  private skillOf(result: { id: number }): string {
    return this.docs.get(result.id)?.skill ?? '';
  }

  /**
   * Describes the section a search result matched.
   *
   * @param result - A result for a section document.
   * @returns The passage, its snippet cut around the first matched term.
   */
  private passageOf(result: RankedDoc): Passage {
    const chunk = this.docs.get(result.id)?.chunk;
    return {
      path: chunk?.path ?? BODY_PATH,
      heading: chunk?.heading ?? '',
      snippet: snippetOf(chunk?.text ?? '', result.terms),
      score: result.score,
    };
  }
}
