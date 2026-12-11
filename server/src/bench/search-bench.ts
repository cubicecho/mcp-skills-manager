// Measures skill search: BM25 alone against cosine alone and the two fused, on a folder of exported skills and a file of
// questions with known answers. Run from the repo root:
//   node server/src/bench/search-bench.ts --skills <dir> --questions <file.json> [--model granite-small]
//     [--floors 0.7,0.75,0.8] [--examples <examples.json>] [--cache <dir>] [--out <report.json>]
// --model is a local ONNX model (granite-small, embeddinggemma) or a Model2Vec static one (potion-base-8M, blink-8M,
// potion-retrieval-32M). --examples maps skill names to example requests, merged into each skill's frontmatter.
import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { Skill } from '@mcp-skills/shared';
import { parseDocument } from '../config/skill-content.ts';
import { readSkillsFolder } from '../config/skill-dir.ts';
import { isBinary } from '../config/skill-files.ts';
import type { Embedder, LocalModelName, StaticModelName } from '../skills/embedder.ts';
import { LOCAL_MODELS, LocalEmbedder, STATIC_MODELS, StaticEmbedder } from '../skills/embedder.ts';
import type { LexicalOptions, RankOptions, SkillHit } from '../skills/search-index.ts';
import { BODY_PATH, SkillSearchIndex } from '../skills/search-index.ts';
import { VectorStore } from '../skills/vector-store.ts';

/** One question with a known answer. */
interface Question {
  id: string;
  query: string;
  /** What kind of question it is, so the report can break results down: see the README beside this file. */
  kind: string;
  /** The skill that answers it. */
  skill: string;
  /** The file that answers it, relative to the skill's folder; left out or empty for the skill's own body. */
  path?: string;
  /** The heading of the section that answers it; left out when any section of the file will do. */
  heading?: string;
}

/** The questions file. */
interface QuestionSet {
  questions: Question[];
  /** Prompts no skill answers, for how often each mode returns something anyway. */
  unrelated: string[];
}

/** One way of searching, as the report names it. */
interface Variant {
  label: string;
  options: RankOptions;
  /** How its index's BM25 sees text; left out, as today. */
  lexical?: LexicalOptions;
}

/** How many skills a search returns, as `search_skills` does by default. */
const SEARCH_LIMIT = 10;

/** The ranks recall is reported at. */
const RECALL_AT = [1, 3, 5] as const;

/** Parses the command line. */
function readArgs() {
  const { values } = parseArgs({
    options: {
      skills: { type: 'string' },
      questions: { type: 'string' },
      model: { type: 'string', default: 'granite-small' },
      floors: { type: 'string', default: '0.7,0.75,0.8' },
      examples: { type: 'string' },
      cache: { type: 'string', default: path.join(homedir(), '.cache', 'mcp-skills-bench', 'models') },
      out: { type: 'string' },
    },
  });
  if (values.skills === undefined || values.questions === undefined) {
    throw new Error('Usage: search-bench.ts --skills <dir> --questions <file.json> [--model] [--floors] [--out]');
  }
  const models = [...Object.keys(LOCAL_MODELS), ...Object.keys(STATIC_MODELS)];
  if (models.includes(values.model) === false) {
    throw new Error(`--model must be one of ${models.join(', ')}`);
  }
  return { ...values, skills: values.skills, questions: values.questions, model: values.model };
}

/** Loads the model the command line names. */
async function loadEmbedder(model: string, cache: string): Promise<Embedder> {
  if (model in STATIC_MODELS) {
    return StaticEmbedder.load(model as StaticModelName, path.join(path.dirname(cache), 'm2v'));
  }
  return LocalEmbedder.load(LOCAL_MODELS[model as LocalModelName], cache);
}

/**
 * Reads a folder of exported skills.
 *
 * @param dir - The folder.
 * @returns The skills, and per skill the text of each supporting file.
 */
async function loadSkills(dir: string): Promise<{ skills: Skill[]; files: Map<string, Map<string, Buffer>> }> {
  const folder = await readSkillsFolder(dir);
  for (const { entry, reason } of folder.skipped) {
    console.error(`skipped ${entry}: ${reason}`);
  }
  const files = new Map<string, Map<string, Buffer>>();
  const skills = folder.found.map(({ bundle, changedAt }, i): Skill => {
    const parsed = parseDocument(bundle.document);
    files.set(bundle.name, new Map(bundle.files.map((file) => [file.path, file.content])));
    return {
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      name: bundle.name,
      format: bundle.format,
      description: parsed.description,
      body: parsed.body,
      global: true,
      readOnly: false,
      path: bundle.name,
      updatedAt: changedAt.toISOString(),
      files: bundle.files.map((file) => ({ path: file.path, type: 'file', size: file.content.length })),
      tags: parsed.tags,
      frontmatter: parsed.frontmatter,
      version: 1,
    } as Skill;
  });
  return { skills, files };
}

/** Rank of the expected skill in a search's hits, from 1; 0 when it is missing. */
function rankOf(hits: SkillHit[], skill: string): number {
  return hits.findIndex((hit) => hit.skill.name === skill) + 1;
}

/** Whether a passage is the expected section. */
function isExpectedPassage(passage: { path: string; heading: string }, question: Question): boolean {
  const samePath = passage.path === (question.path ?? BODY_PATH);
  return samePath && (question.heading === undefined || passage.heading === question.heading);
}

/** One variant's results over the question set. */
interface VariantReport {
  label: string;
  recall: Record<string, number>;
  mrr: number;
  /** How often the expected section was among the passages named for the expected skill. */
  sectionInHit: number;
  /** How often searching inside the expected skill put the expected section in its top three. */
  sectionInSkill: number;
  byKind: Record<string, { n: number; top1: number; recall3: number }>;
  /** Share of unrelated prompts that returned at least one skill. */
  unrelatedAnswered: number;
  msPerQuery: number;
  misses: Array<{ id: string; query: string; expected: string; got: string[] }>;
}

/** Runs one variant over every question. */
async function runVariant(index: SkillSearchIndex, skills: Skill[], set: QuestionSet, variant: Variant) {
  const reciprocal: number[] = [];
  const hitsAt = new Map<number, number>(RECALL_AT.map((k) => [k, 0]));
  let sectionInHit = 0;
  let sectionInSkill = 0;
  const byKind: VariantReport['byKind'] = {};
  const misses: VariantReport['misses'] = [];
  const started = performance.now();
  for (const question of set.questions) {
    const hits = await index.search(skills, {
      query: question.query,
      tags: [],
      limit: SEARCH_LIMIT,
      ...variant.options,
    });
    const rank = rankOf(hits, question.skill);
    reciprocal.push(rank > 0 ? 1 / rank : 0);
    for (const k of RECALL_AT) {
      if (rank > 0 && rank <= k) {
        hitsAt.set(k, (hitsAt.get(k) ?? 0) + 1);
      }
    }
    const kind = byKind[question.kind] ?? { n: 0, top1: 0, recall3: 0 };
    byKind[question.kind] = kind;
    kind.n += 1;
    kind.top1 += rank === 1 ? 1 : 0;
    kind.recall3 += rank > 0 && rank <= 3 ? 1 : 0;
    if (rank !== 1) {
      misses.push({
        id: question.id,
        query: question.query,
        expected: question.skill,
        got: hits.slice(0, 3).map((hit) => hit.skill.name),
      });
    }
    const hit = hits[rank - 1];
    if (hit?.passages.some((passage) => isExpectedPassage(passage, question))) {
      sectionInHit += 1;
    }
    const expectedSkill = skills.find((skill) => skill.name === question.skill);
    if (expectedSkill !== undefined) {
      const passages = await index.searchPassages(expectedSkill, question.query, 3, variant.options);
      if (passages.some((passage) => isExpectedPassage(passage, question))) {
        sectionInSkill += 1;
      }
    }
  }
  const elapsed = performance.now() - started;
  let answered = 0;
  for (const prompt of set.unrelated) {
    const hits = await index.search(skills, { query: prompt, tags: [], limit: SEARCH_LIMIT, ...variant.options });
    answered += hits.length > 0 ? 1 : 0;
  }
  const n = set.questions.length;
  const report: VariantReport = {
    label: variant.label,
    recall: Object.fromEntries(RECALL_AT.map((k) => [`@${k}`, (hitsAt.get(k) ?? 0) / n])),
    mrr: reciprocal.reduce((a, b) => a + b, 0) / n,
    sectionInHit: sectionInHit / n,
    sectionInSkill: sectionInSkill / n,
    byKind,
    unrelatedAnswered: set.unrelated.length > 0 ? answered / set.unrelated.length : 0,
    // Two searches a question: the catalogue's and the one inside the skill.
    msPerQuery: elapsed / (n * 2),
    misses,
  };
  return report;
}

/** Formats a share as a percentage. */
const pct = (value: number) => `${(value * 100).toFixed(1)}%`;

/** Runs the benchmark. */
async function main(): Promise<void> {
  const args = readArgs();
  const { skills, files } = await loadSkills(args.skills);
  const set = JSON.parse(await readFile(args.questions, 'utf8')) as QuestionSet;
  if (args.examples !== undefined) {
    const examples = JSON.parse(await readFile(args.examples, 'utf8')) as Record<string, string[]>;
    for (const skill of skills) {
      const own = examples[skill.name];
      if (own === undefined) {
        console.error(`no examples for ${skill.name}`);
      } else {
        skill.frontmatter = { ...skill.frontmatter, examples: own };
      }
    }
  }
  const readFileOf = async (skillName: string, relPath: string) => {
    const content = files.get(skillName)?.get(relPath);
    if (content === undefined) {
      throw new Error(`No file ${relPath} in ${skillName}`);
    }
    return { content: content.toString('utf8'), binary: isBinary(content) };
  };

  const loadStarted = performance.now();
  const embedder = await loadEmbedder(args.model, args.cache);
  const loadMs = performance.now() - loadStarted;
  // Vectors from an earlier run of the same model, so changing only the questions or the fusion does not embed again.
  const cacheFile = path.join(args.cache, `vectors-${embedder.name}.json`);
  const saved = await readFile(cacheFile, 'utf8').then(
    (text) => JSON.parse(text) as Array<[string, number[]]>,
    () => [],
  );
  const vectors = new VectorStore(
    embedder,
    saved.map(([key, values]) => [key, Float32Array.from(values)]),
  );
  const index = new SkillSearchIndex({ getSkills: () => skills, readFile: readFileOf, vectors });
  // One index per lexical setting, each with a store of its own (document ids are per index) seeded from the first's
  // vectors, so nothing is embedded twice.
  const indexes = new Map<string, SkillSearchIndex>([['{}', index]]);
  const indexFor = async (lexical: LexicalOptions | undefined) => {
    const key = JSON.stringify(lexical ?? {});
    let found = indexes.get(key);
    if (found === undefined) {
      const own = new VectorStore(embedder, vectors.cached());
      found = new SkillSearchIndex({ getSkills: () => skills, readFile: readFileOf, vectors: own, lexical });
      await found.search(skills, { query: 'warm up', tags: [], limit: 1, mode: 'lexical' });
      indexes.set(key, found);
    }
    return found;
  };
  const indexStarted = performance.now();
  // The first search builds the index, embedding every passage.
  await index.search(skills, { query: 'warm up', tags: [], limit: 1, mode: 'lexical' });
  const indexMs = performance.now() - indexStarted;
  if (vectors.embeddedCount > 0) {
    await writeFile(cacheFile, JSON.stringify(vectors.cached().map(([key, v]) => [key, Array.from(v)])));
  }

  const floors = args.floors.split(',').map(Number);
  // What main ranks with since #67; the baseline every other variant adds to.
  const main: LexicalOptions = { trail: true, wholeIdentifiers: true };
  const withExamples = (boost: number): LexicalOptions => ({ ...main, examples: boost });
  const EXAMPLE_BOOST = 2;
  const variants: Variant[] = [
    { label: 'lexical, before #67', options: { mode: 'lexical' } },
    { label: 'lexical (main)', options: { mode: 'lexical' }, lexical: main },
    ...[1, 2, 3].map((boost) => ({
      label: `lexical + examples ×${boost}`,
      options: { mode: 'lexical' } as const,
      lexical: withExamples(boost),
    })),
    ...floors.map(
      (floor) =>
        ({ label: `dense, floor ${floor}`, options: { mode: 'dense', minCosine: floor }, lexical: main }) as const,
    ),
    ...floors.map(
      (floor) =>
        ({
          label: `dense + examples, floor ${floor}`,
          options: { mode: 'dense', minCosine: floor },
          lexical: withExamples(EXAMPLE_BOOST),
        }) as const,
    ),
    ...floors.map(
      (floor) =>
        ({
          label: `fused, floor ${floor}`,
          options: { mode: 'hybrid', minCosine: floor, fuseSkills: true },
          lexical: main,
        }) as const,
    ),
    ...floors.map(
      (floor) =>
        ({
          label: `fused + examples, floor ${floor}`,
          options: { mode: 'hybrid', minCosine: floor, fuseSkills: true },
          lexical: withExamples(EXAMPLE_BOOST),
        }) as const,
    ),
  ];

  const reports: VariantReport[] = [];
  for (const variant of variants) {
    reports.push(await runVariant(await indexFor(variant.lexical), skills, set, variant));
  }

  const kinds = [...new Set(set.questions.map((q) => q.kind))].sort();
  console.log(
    `\n${skills.length} skills, ${set.questions.length} questions, ${set.unrelated.length} unrelated prompts`,
  );
  console.log(
    `model ${embedder.name}: loaded in ${(loadMs / 1000).toFixed(1)} s, index built in ${(indexMs / 1000).toFixed(1)} s (${vectors.embeddedCount} pieces embedded, ${vectors.cached().length} held)\n`,
  );
  const header = [
    'variant',
    'top-1',
    '@3',
    '@5',
    'MRR',
    'sect/hit',
    'sect/skill',
    ...kinds.map((k) => `${k} @1`),
    'unrel',
    'ms/q',
  ];
  console.log(`| ${header.join(' | ')} |`);
  console.log(`|${header.map(() => ' --- ').join('|')}|`);
  for (const r of reports) {
    const row = [
      r.label,
      pct(r.recall['@1'] ?? 0),
      pct(r.recall['@3'] ?? 0),
      pct(r.recall['@5'] ?? 0),
      r.mrr.toFixed(3),
      pct(r.sectionInHit),
      pct(r.sectionInSkill),
      ...kinds.map((k) => {
        const kind = r.byKind[k];
        return kind ? pct(kind.top1 / kind.n) : '-';
      }),
      pct(r.unrelatedAnswered),
      r.msPerQuery.toFixed(1),
    ];
    console.log(`| ${row.join(' | ')} |`);
  }
  if (args.out !== undefined) {
    await writeFile(
      args.out,
      JSON.stringify({ model: embedder.name, loadMs, indexMs, skills: skills.length, reports }, null, 2),
    );
    console.log(`\nreport with every miss: ${args.out}`);
  }
}

await main();
